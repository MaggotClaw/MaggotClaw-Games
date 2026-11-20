"""What live_check.py and live_check_requests.py share: the small cookie-keeping Browser and the PASS/FAIL printer.
No run happens on import. Never prints passwords or cookies."""
import http.client, json, re, secrets, urllib.parse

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
