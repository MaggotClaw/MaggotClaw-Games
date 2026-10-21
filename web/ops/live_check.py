"""LIVE check of Web Instar (instar Blueprint 5.4), from outside over HTTPS, with throwaway hub accounts only.
usage: py -3.12 web/ops/live_check.py <reader invite code> <owner invite code>
  (make the two one-day codes first, on the box:  adm invite --name TEST-DELETE-ME-reader --role reader --days 1, and
   the same with TEST-DELETE-ME-owner --role owner)
Accounts made at the hub: TEST-DELETE-ME-in1 (NOT invited), TEST-DELETE-ME-in2 (reader), TEST-DELETE-ME-in3 (test owner).
Prints PASS/FAIL lines and the names to clean up; never prints passwords or cookies."""
import http.client, json, re, secrets, sys, urllib.parse

HUB, SITE = "account.maggotclawgames.com", "instar.maggotclawgames.com"
results = []


def ok(label, cond, extra=""):
    results.append((label, bool(cond)))
    print(("PASS " if cond else "FAIL ") + label + (f"  [{extra}]" if extra else ""))


class Browser:
    def __init__(self):
        self.jars = {HUB: {}, SITE: {}}

    def req(self, host, method, path, body=None, form=None):
        c = http.client.HTTPSConnection(host, timeout=30)
        h = {"User-Agent": "instar-live-check/1", "Sec-Fetch-Site": "same-origin"}
        if self.jars[host]:
            h["Cookie"] = "; ".join(f"{k}={v}" for k, v in self.jars[host].items())
        data = None
        if form is not None:
            data = urllib.parse.urlencode(form).encode(); h["Content-Type"] = "application/x-www-form-urlencoded"; h["Origin"] = "https://" + host
        elif body is not None:
            data = json.dumps(body).encode(); h["Content-Type"] = "application/json"; h["Origin"] = "https://" + host
        c.request(method, path, body=data, headers=h)
        r = c.getresponse(); raw = r.read()
        for k, v in r.getheaders():
            if k.lower() == "set-cookie":
                n, val = v.split(";")[0].split("=", 1)
                if "Max-Age=0" in v: self.jars[host].pop(n, None)
                else: self.jars[host][n] = val
        r.text = raw.decode("utf-8", "replace"); r.hdrs = {k.lower(): v for k, v in r.getheaders()}
        c.close(); return r

    def j(self, path):
        r = self.req(SITE, "GET", path)
        try: return r.status, json.loads(r.text)
        except Exception: return r.status, r.text

    def signup(self, name):
        pw = "Ti-" + secrets.token_urlsafe(14)
        tok = re.search(r'name="csrf" value="([^"]+)"', self.req(HUB, "GET", "/signup").text).group(1)
        r = self.req(HUB, "POST", "/signup", form={"csrf": tok, "username": name, "password": pw, "password2": pw, "adult": "1", "terms": "1", "next": "/account"})
        ok(f"hub sign-up {name}", r.status == 200, str(r.status))

    def signin(self, name, pw):
        tok = re.search(r'name="csrf" value="([^"]+)"', self.req(HUB, "GET", "/signin").text).group(1)
        r = self.req(HUB, "POST", "/signin", form={"csrf": tok, "username": name, "password": pw, "next": "/account"})
        ok(f"hub sign-in {name}", r.status == 303, str(r.status))

    def instar_signin(self, invite=None, expect_consent=True):
        """Instar start -> hub authorize (consent the first time) -> Instar callback. Returns the callback's redirect."""
        q = "?invite=" + urllib.parse.quote(invite) if invite else ""
        r = self.req(SITE, "GET", "/auth/mcg/start" + q)
        loc = r.hdrs.get("location", "")
        if not (r.status == 302 and loc.startswith("https://" + HUB + "/authorize?")):
            return f"start failed {r.status} {loc[:60]}"
        u = urllib.parse.urlsplit(loc)
        r = self.req(HUB, "GET", u.path + "?" + u.query)
        if r.status == 200:
            ok("consent page names Instar and asks nothing about points",
               "Instar" in r.text and "has no points" in r.text and 'name="show_total"' not in r.text)
            tok = re.search(r'name="csrf" value="([^"]+)"', r.text).group(1)
            fields = dict(re.findall(r'<input type="hidden" name="([^"]+)" value="([^"]*)"', r.text))
            fields = {k: v.replace("&amp;", "&") for k, v in fields.items()}
            fields.update({"csrf": tok, "decision": "allow"})
            r = self.req(HUB, "POST", "/consent", form=fields)
        loc = r.hdrs.get("location", "")
        if not loc.startswith("https://" + SITE + "/auth/mcg/callback?"):
            return f"authorize failed {r.status} {loc[:60]}"
        cb = urllib.parse.urlsplit(loc)
        r = self.req(SITE, "GET", cb.path + "?" + cb.query)
        return r.hdrs.get("location", f"status {r.status}")


reader_code, owner_code = sys.argv[1], sys.argv[2]
# --owner-part <hub name> <hub password> <reader hub name> <reader hub password>: run only part 3 with accounts made
# on the box (the hub allows 5 sign-ups per IP per hour, so a second full run from one PC hits it).
OWNER_ONLY = len(sys.argv) > 3 and sys.argv[3] == "--owner-part"
if OWNER_ONLY:
    b = Browser(); b.signin(sys.argv[6], sys.argv[7])
    o = Browser(); o.signin(sys.argv[4], sys.argv[5])
    loc = b.instar_signin(reader_code); ok("invited reader signs in", loc == "/", loc)
    ok("reader reads Chapter 1", "Black water keeps nothing" in str(b.j("/api/chapters/1")[1]))

def full():
    global b
    # 0. outside basics
    b0 = Browser()
    r = b0.req(SITE, "GET", "/"); ok("page loads over HTTPS (200) with noindex", r.status == 200 and "noindex" in r.hdrs.get("x-robots-tag", ""), str(r.status))
    ok("robots.txt disallows all", "Disallow: /" in b0.req(SITE, "GET", "/robots.txt").text)
    ok("API needs sign-in (401)", b0.req(SITE, "GET", "/api/chapters").status == 401)
    ok("no directory listing / no data path", b0.req(SITE, "GET", "/state/instar.json").status == 404 and b0.req(SITE, "GET", "/book/").status == 404)
    ok("back-channel closed through Caddy (403)", b0.req(SITE, "POST", "/sso/unlinked", body={}).status == 403)
    ok("AI door needs a token (401)", b0.req(SITE, "POST", "/mcp", body={"jsonrpc": "2.0", "id": 1, "method": "tools/list"}).status == 401)

    # 1. an account that is NOT invited is refused
    a = Browser(); a.signup("TEST-DELETE-ME-in1")
    loc = a.instar_signin()
    ok("non-invited MaggotClaw account refused", loc == "/?e=not-invited", loc)
    st, me = a.j("/api/me"); ok("refused account has no Instar session", st == 200 and me.get("person") is None)
    ok("refused account cannot read", a.j("/api/chapters")[0] == 401)

    # 2. invited reader signs in and reads Chapter 1
    b = Browser(); b.signup("TEST-DELETE-ME-in2")
    loc = b.instar_signin(reader_code)
    ok("invited reader signs in -> /", loc == "/", loc)
    st, me = b.j("/api/me"); ok("reader session, role reader", st == 200 and (me.get("person") or {}).get("role") == "reader", json.dumps(me)[:100])
    cookie = b.jars[SITE]
    ok("session cookie is __Host- (Secure, path /)", any(k.startswith("__Host-instar_sid") for k in cookie))
    st, ch = b.j("/api/chapters")
    ready = [c["chapter"] for c in ch if c.get("ready")] if st == 200 else []
    ok("chapter list: only Chapter 1 ready, the rest listed as not ready", st == 200 and ready == [1] and len(ch) > 1, f"{st} ready={ready} total={len(ch) if st == 200 else '-'}")
    st, c1 = b.j("/api/chapters/1")
    ok("reader reads Chapter 1 (Reader Copy v9.7 text)", st == 200 and c1.get("version") == "9.7" and "Black water keeps nothing" in c1.get("text", ""), f"{st} {str(c1)[:80] if st != 200 else c1.get('readFrom')}")
    ok("Chapter 2 is not ready for a reader (404)", b.j("/api/chapters/2")[0] == 404)
    ok("readers get no drafts (403)", b.j("/api/chapters/1?part=draft")[0] == 403)
    ok("readers get no Codex (403)", b.j("/api/codex")[0] == 403)
    ok("readers get no People page (403)", b.j("/api/people")[0] == 403)
    r = b.req(SITE, "POST", "/api/comments", body={"chapter": 1, "part": "reader", "text": "TEST-DELETE-ME live check comment", "anchor": "Black water keeps nothing."})
    ok("reader can leave a comment", r.status == 200, str(r.status))
    r = b.req(SITE, "POST", "/api/logout", body={}); b.jars[SITE].clear()
    loc = b.instar_signin()
    ok("reader signs in again later without the link (no consent)", loc == "/", loc)
    ok("invitation link is single-use", Browser().req(SITE, "POST", "/api/invite/check", body={"code": reader_code}).text.find("already been used") > 0)


if not OWNER_ONLY:
    full()

# 3. test owner: invite list management works (stands in for the real owner, whose password we do not have)
if not OWNER_ONLY:
    o = Browser(); o.signup("TEST-DELETE-ME-in3")
loc = o.instar_signin(owner_code); ok("test owner signs in", loc == "/", loc)
st, ppl = o.j("/api/people")
names = [p["name"] for p in ppl.get("people", [])] if st == 200 else []
ok("owner sees the invite list (Maggot owner + the test reader)", st == 200 and "Maggot" in names and "TEST-DELETE-ME-reader" in names, f"{st} {names}")
r = o.req(SITE, "POST", "/api/invites", body={"name": "TEST-DELETE-ME-editor", "role": "editor", "days": 1})
inv = json.loads(r.text) if r.status == 200 else {}
ok("owner makes an invitation link", r.status == 200 and "/invite#" in inv.get("link", ""), str(r.status))
st, ppl = o.j("/api/people")
pend = [i for i in ppl.get("invites", []) if i["name"] == "TEST-DELETE-ME-editor"]
r = o.req(SITE, "POST", f"/api/invites/{pend[0]['id']}/cancel", body={}) if pend else None
ok("owner cancels an unused invitation", bool(r) and r.status == 200 and json.loads(r.text).get("cancelled") == 1)
rid = next((p["id"] for p in ppl.get("people", []) if p["name"] == "TEST-DELETE-ME-reader"), None)
r = o.req(SITE, "POST", f"/api/people/{rid}", body={"remove": True})
ok("owner removes the reader", r.status == 200, str(r.status))
ok("removed reader is signed out at once", b.j("/api/chapters")[0] == 401)
loc = b.instar_signin(); ok("removed reader is refused at sign-in", loc == "/?e=not-invited", loc)
st, cx = o.j("/api/codex"); ok("owner sees the Codex", st == 200 and any("ID Registry" in e["title"] for e in cx), str(st))

print("CLEANUP hub: TEST-DELETE-ME-in1 TEST-DELETE-ME-in2 TEST-DELETE-ME-in3; instar: TEST-DELETE-ME-reader TEST-DELETE-ME-owner")
print("SUMMARY", sum(1 for _, v in results if v), "/", len(results))
sys.exit(0 if all(v for _, v in results) else 1)
