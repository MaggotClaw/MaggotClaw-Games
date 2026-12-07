"""LIVE check of Web Instar's Request access (2026-10-22), from outside over HTTPS, throwaway hub accounts only.
usage: py -3.12 web/ops/live_check_requests.py phase1 <owner invite code> <owner name> <pw> <A name> <pw> <B name> <pw> <state.json>
       py -3.12 web/ops/live_check_requests.py phase2 <state.json>
phase1: A asks (reader->approved as reader by the test owner on the web), B asks (editor) and is left WAITING
        (so VaultMag's INSTAR tab can be looked at with a real waiting request).
phase2: the test owner makes an AI token marked "may handle access requests"; through /mcp it lists and turns B
        down with a reason; B sees it; the token is revoked.
Accounts are made on the box (the hub allows 5 sign-ups per IP per hour). Never prints passwords or cookies."""
import json, os, sys
from live_common import SITE, results, ok, Browser     # the Browser and ok() it shares with live_check.py

def save(path, **browsers):
    # write beside it first, so a crash mid-write never leaves phase2 a half state file
    with open(path + ".tmp", "w") as f:
        json.dump({k: v.jars for k, v in browsers.items()} | {"extra": EXTRA}, f)
    os.replace(path + ".tmp", path)

def load(path):
    d = json.load(open(path))
    out = {}
    for k, v in d.items():
        if k == "extra": continue
        b = Browser(); b.jars = v; out[k] = b
    return out, d.get("extra", {})

EXTRA = {}
mode = sys.argv[1]
if mode == "phase1":
    code, on, op, an, ap, bn, bp, statef = sys.argv[2:10]
    js = Browser().req(SITE, "GET", "/app.js").text
    ok("landing page has 'Sign in to request access'", "Sign in to request access" in js)
    a = Browser(); a.signin(an, ap)
    loc = a.instar_signin()
    ok("not-on-list account -> Request access page", loc == "/#/request", loc)
    st, me = a.j("/api/me"); ok("applicant, nothing asked yet", (me.get("applicant") or {}).get("status") == "none", json.dumps(me)[:120])
    ok("applicant cannot read the book", a.j("/api/chapters")[0] == 401)
    r = a.req(SITE, "POST", "/api/request", body={"name": "TEST-DELETE-ME Ada", "role": "reader", "note": "Live check, please approve."})
    ok("request sent", r.status == 200, f"{r.status} {r.text[:80]}")
    r = a.req(SITE, "POST", "/api/request", body={"name": "TEST-DELETE-ME Ada 2", "role": "editor"})
    ok("second open request refused (409)", r.status == 409, str(r.status))
    st, me = a.j("/api/me"); ok("requester sees 'waiting'", (me.get("applicant") or {}).get("status") == "waiting")
    o = Browser(); o.signin(on, op)
    loc = o.instar_signin(code); ok("test owner signs in", loc == "/", loc)
    st, me = o.j("/api/me"); ok("owner's badge count >= 1", (me.get("waitingRequests") or 0) >= 1, str(me.get("waitingRequests")))
    st, lst = o.j("/api/requests")
    ada = next((x for x in lst.get("waiting", []) if x["name"] == "TEST-DELETE-ME Ada"), None)
    ok("owner sees Ada's request with role + note", bool(ada) and ada["role"] == "reader" and "Live check" in ada["note"])
    ok("no private ID in the owner's list", "s_" not in json.dumps(lst).replace("status", ""))
    r = o.req(SITE, "POST", f"/api/requests/{ada['id']}/decide", body={"decision": "approve"})
    ok("owner approves (as asked: reader)", r.status == 200 and json.loads(r.text).get("role") == "reader", r.text[:80])
    st, me = a.j("/api/me"); ok("Ada is in on her next visit (no new sign-in)", (me.get("person") or {}).get("role") == "reader", json.dumps(me)[:100])
    ok("Ada reads Chapter 1", "Black water keeps nothing" in str(a.j("/api/chapters/1")[1]))
    b = Browser(); b.signin(bn, bp)
    loc = b.instar_signin(); ok("second account -> Request access page", loc == "/#/request", loc)
    r = b.req(SITE, "POST", "/api/request", body={"name": "TEST-DELETE-ME Bo", "role": "editor", "note": "I'd like to edit. (live check)"})
    ok("Bo asks to be an editor", r.status == 200, str(r.status))
    save(statef, o=o, b=b)
else:
    statef = sys.argv[2]
    bs, EXTRA = load(statef); o, b = bs["o"], bs["b"]
    r = o.req(SITE, "POST", "/api/tokens", body={"name": "TEST-DELETE-ME ai", "kind": "ai", "requests": True})
    tok = json.loads(r.text) if r.status == 200 else {}
    ok("owner makes an ai token marked 'may handle access requests'", tok.get("requests") is True, str(r.status))
    plain = json.loads(o.req(SITE, "POST", "/api/tokens", body={"name": "TEST-DELETE-ME ai plain", "kind": "ai"}).text)
    def mcp(t, body):
        import http.client
        h = http.client.HTTPSConnection(SITE, timeout=30)
        h.request("POST", "/mcp", body=json.dumps(body), headers={"Authorization": "Bearer " + t, "Content-Type": "application/json"})
        x = h.getresponse(); out = json.loads(x.read() or b"{}"); h.close(); return out
    tools = [t["name"] for t in mcp(plain["token"], {"jsonrpc": "2.0", "id": 1, "method": "tools/list"})["result"]["tools"]]
    ok("unmarked ai token has no request tools", "list_access_requests" not in tools)
    tools = [t["name"] for t in mcp(tok["token"], {"jsonrpc": "2.0", "id": 2, "method": "tools/list"})["result"]["tools"]]
    ok("marked ai token has list/decide tools", "list_access_requests" in tools and "decide_access_request" in tools)
    seen = json.loads(mcp(tok["token"], {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "list_access_requests", "arguments": {}}})["result"]["content"][0]["text"])
    bo = next((x for x in seen["waiting"] if x["name"] == "TEST-DELETE-ME Bo"), None)
    ok("AI sees Bo's request", bool(bo))
    own = mcp(tok["token"], {"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {"name": "decide_access_request", "arguments": {"id": bo["id"], "decision": "approve", "role": "owner"}}})
    ok("AI may not make an owner", own["result"].get("isError") is True)
    down = mcp(tok["token"], {"jsonrpc": "2.0", "id": 5, "method": "tools/call", "params": {"name": "decide_access_request", "arguments": {"id": bo["id"], "decision": "turn_down", "reason": "Live check: turned down."}}})
    ok("AI turns Bo down on the owner's word", json.loads(down["result"]["content"][0]["text"]).get("status") == "turned_down")
    st, me = b.j("/api/me")
    ok("Bo sees 'turned down' + reason", (me.get("applicant") or {}).get("status") == "turned_down" and "Live check" in (me["applicant"].get("reason") or ""), json.dumps(me)[:120])
    ok("Bo cannot ask again (409)", b.req(SITE, "POST", "/api/request", body={"name": "x", "role": "reader"}).status == 409)
    acts = [x["action"] for x in o.j("/api/log")[1]]
    ok("log has requested / approved / turned down", all(a in acts for a in ("access requested", "approved an access request", "turned down an access request")))
    st, ppl = o.j("/api/people")
    for t in ppl.get("tokens", []):
        if t["name"].startswith("TEST-DELETE-ME"):
            o.req(SITE, "POST", f"/api/tokens/{t['id']}/revoke", body={})
    ok("test tokens revoked (door shut)", "result" not in mcp(tok["token"], {"jsonrpc": "2.0", "id": 6, "method": "tools/list"}))
print("SUMMARY", sum(1 for _, v in results if v), "/", len(results))
sys.exit(0 if all(v for _, v in results) else 1)
