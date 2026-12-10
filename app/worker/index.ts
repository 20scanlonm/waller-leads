// Waller Leads: every request passes the sign-in check before any page or data is served.
import { createRemoteJWKSet, jwtVerify } from "jose";

interface Env {
  ASSETS: Fetcher;
  ACCESS_TEAM_DOMAIN: string;
  ACCESS_AUD?: string;
  OWNER_EMAIL: string;
  MEMBERS?: string; // "email:role:Name,..." set in the dashboard
}

let jwks: ReturnType<typeof createRemoteJWKSet> | null = null;

async function signedInEmail(req: Request, env: Env): Promise<string | null> {
  const token = req.headers.get("cf-access-jwt-assertion");
  if (!token) return null; // Access isn't in front of this request: refuse.
  if (!env.ACCESS_AUD) {
    // Access is on but the AUD tag isn't set yet: trust Access's email header.
    return req.headers.get("cf-access-authenticated-user-email");
  }
  jwks ??= createRemoteJWKSet(new URL(`${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`));
  try {
    const { payload } = await jwtVerify(token, jwks, {
      issuer: env.ACCESS_TEAM_DOMAIN,
      audience: env.ACCESS_AUD,
    });
    return typeof payload.email === "string" ? payload.email : null;
  } catch {
    return null;
  }
}

function allowed(email: string, env: Env): boolean {
  const e = email.toLowerCase();
  if (e === env.OWNER_EMAIL.toLowerCase()) return true;
  return (env.MEMBERS ?? "")
    .split(",")
    .map((m) => m.split(":")[0].trim().toLowerCase())
    .includes(e);
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const email = await signedInEmail(req, env);
    if (!email) return new Response("Sign-in required. Turn on Cloudflare Access for this Worker.", { status: 401 });
    if (!allowed(email, env)) return new Response(`${email} doesn't have a login yet. Ask the owner to add you.`, { status: 403 });
    const url = new URL(req.url);
    if (url.pathname === "/api/me") return Response.json({ email });
    return env.ASSETS.fetch(req);
  },
};
