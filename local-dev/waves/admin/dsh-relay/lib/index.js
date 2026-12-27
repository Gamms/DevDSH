// src/fence.ts
import { networkInterfaces } from "node:os";
var EMULATOR_HOST_ALIAS = "10.0.2.2";
function header(headers, name2) {
  const value = headers[name2];
  return typeof value === "string" ? value : void 0;
}
function parseAuthority(authority) {
  try {
    return new URL(`http://${authority}`);
  } catch {
    return void 0;
  }
}
function canonicalAuthority(authority, parsed) {
  const port = parsed.port !== "" ? parsed.port : new URL(`https://${authority}`).port;
  return port === "" ? parsed.hostname : `${parsed.hostname}:${port}`;
}
function isLoopbackHostname(hostname3) {
  if (hostname3 === "localhost" || hostname3 === "[::1]") return true;
  const parts = hostname3.split(".");
  return parts.length === 4 && parts[0] === "127" && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}
function isPrivateAddress(address) {
  const bare = address.replace(/^\[/, "").replace(/\]$/, "").replace(/^::ffff:/i, "");
  if (bare === "::1") return true;
  const lower = bare.toLowerCase();
  if (lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("fe80")) return true;
  const octets = bare.split(".");
  if (octets.length !== 4) return false;
  if (!octets.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)) return false;
  const a = Number(octets[0]);
  const b = Number(octets[1]);
  if (a === 10 || a === 127) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  return false;
}
function isLoopbackAddress(address) {
  const bare = address.replace(/^\[/, "").replace(/\]$/, "").replace(/^::ffff:/i, "").toLowerCase();
  return bare === "::1" || isLoopbackHostname(bare);
}
function isGrantableAddress(address) {
  if (!isPrivateAddress(address) || isLoopbackAddress(address)) return false;
  const bare = address.replace(/^\[/, "").replace(/\]$/, "").replace(/^::ffff:/i, "");
  return !localAddresses().includes(bare);
}
function assertTrustedAuthority(entry) {
  const parsed = parseAuthority(entry);
  if (parsed !== void 0 && canonicalAuthority(entry, parsed) === entry.toLowerCase()) return;
  throw new Error(`dsh-relay: trustedHosts entry ${JSON.stringify(entry)} is not a bare host[:port] authority`);
}
function localAddresses() {
  const addresses = [];
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === "IPv4" && !entry.internal) addresses.push(entry.address);
    }
  }
  return addresses;
}
function relayAuthorities(options) {
  return [.../* @__PURE__ */ new Set([
    "127.0.0.1",
    "localhost",
    ...localAddresses(),
    ...options.publicHostnames,
    ...options.trustedHosts
  ])];
}
function matchesAuthority(hostUrl, authorities) {
  return authorities.some((entry) => {
    const parsed = parseAuthority(entry);
    if (parsed === void 0) return false;
    return canonicalAuthority(entry, parsed) === parsed.hostname ? parsed.hostname === hostUrl.hostname : parsed.host === hostUrl.host;
  });
}
function isReadNavigation(request) {
  const method = (request.method ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") return false;
  if (header(request.headers, "sec-fetch-mode") !== "navigate") return false;
  const destination = header(request.headers, "sec-fetch-dest");
  return destination === void 0 || destination === "document";
}
function checkFence(request, authorities) {
  const host = header(request.headers, "host");
  if (host === void 0) return "missing-host";
  const hostUrl = parseAuthority(host);
  if (hostUrl === void 0) return "unparsable-host";
  if (!isLoopbackHostname(hostUrl.hostname) && !(request.directLoopbackPeer === true && hostUrl.hostname === EMULATOR_HOST_ALIAS) && !matchesAuthority(hostUrl, authorities)) return "untrusted-host";
  if (header(request.headers, "sec-fetch-site") === "cross-site" && !isReadNavigation(request)) {
    return "cross-site";
  }
  const origin = header(request.headers, "origin");
  if (origin === void 0) return void 0;
  if (origin === "null") return "opaque-origin";
  try {
    return new URL(origin).host === hostUrl.host ? void 0 : "origin-mismatch";
  } catch {
    return "origin-mismatch";
  }
}

// src/auth/handoff.ts
import { randomBytes } from "node:crypto";
var CODE_BYTES = 24;
var HANDOFF_TTL_MS = 6e4;
var MAX_PER_DEVICE = 8;
var MAX_TOTAL = 512;
var HandoffCodes = class {
  #entries = /* @__PURE__ */ new Map();
  /**
   * Mint a code for one device.
   * @param deviceId - the paired device asking.
   * @param next - same-origin path to land on, already validated.
   * @param now - current epoch millis.
   * @returns the opaque code and when it stops being redeemable.
   */
  issue(deviceId, next, now) {
    this.#sweep(now);
    const mine = [...this.#entries].filter(([, entry]) => entry.deviceId === deviceId);
    for (const [code2] of mine.slice(0, Math.max(0, mine.length - MAX_PER_DEVICE + 1))) this.#entries.delete(code2);
    if (this.#entries.size >= MAX_TOTAL) {
      const oldest = this.#entries.keys().next();
      if (oldest.done !== true) this.#entries.delete(oldest.value);
    }
    const code = randomBytes(CODE_BYTES).toString("base64url");
    const expiresAt = now + HANDOFF_TTL_MS;
    this.#entries.set(code, { deviceId, next, issuedAt: now, expiresAt });
    return { code, expiresAt };
  }
  /**
   * Redeem a code, once.
   *
   * The entry is deleted before it is judged, so a code that fails for being
   * expired is as spent as one that succeeded.
   * @param code - the value from the handoff URL.
   * @param now - current epoch millis.
   * @returns the device and landing path, or undefined when unknown, used, or expired.
   */
  consume(code, now) {
    const entry = this.#entries.get(code);
    if (entry === void 0) return void 0;
    this.#entries.delete(code);
    if (now >= entry.expiresAt || now < entry.issuedAt) return void 0;
    return { deviceId: entry.deviceId, next: entry.next };
  }
  /**
   * Drop every outstanding code of one device, for when it is unpaired.
   * @param deviceId - the revoked device.
   */
  revokeDevice(deviceId) {
    for (const [code, entry] of this.#entries) {
      if (entry.deviceId === deviceId) this.#entries.delete(code);
    }
  }
  /** Drop every outstanding code. */
  clear() {
    this.#entries.clear();
  }
  /** How many codes are outstanding, expired ones included until the next issue. */
  get size() {
    return this.#entries.size;
  }
  /** Forget expired codes. */
  #sweep(now) {
    for (const [code, entry] of this.#entries) {
      if (now >= entry.expiresAt) this.#entries.delete(code);
    }
  }
};

// src/auth/password.ts
import { randomBytes as randomBytes2, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
var scryptAsync = promisify(scrypt);
var DEFAULT_COST = 16384;
var BLOCK_SIZE = 8;
var PARALLELISM = 1;
var KEY_LENGTH = 64;
var SALT_BYTES = 16;
function maxmemFor(cost) {
  return 256 * cost * BLOCK_SIZE * 2;
}
async function hashPassword(password) {
  const salt = randomBytes2(SALT_BYTES);
  const derived = await scryptAsync(password.normalize("NFKC"), salt, KEY_LENGTH, {
    N: DEFAULT_COST,
    r: BLOCK_SIZE,
    p: PARALLELISM,
    maxmem: maxmemFor(DEFAULT_COST)
  });
  return {
    salt: salt.toString("hex"),
    hash: derived.toString("hex"),
    cost: DEFAULT_COST,
    updatedAt: Date.now()
  };
}
async function verifyPassword(record, candidate) {
  const expected = Buffer.from(record.hash, "hex");
  const derived = await scryptAsync(candidate.normalize("NFKC"), Buffer.from(record.salt, "hex"), expected.length, {
    N: record.cost,
    r: BLOCK_SIZE,
    p: PARALLELISM,
    maxmem: maxmemFor(record.cost)
  });
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

// src/auth/pairing.ts
import { randomInt } from "node:crypto";

// src/auth/tokens.ts
import { createHmac, randomBytes as randomBytes3, timingSafeEqual as timingSafeEqual2 } from "node:crypto";
var TOKEN_BYTES = 32;
var DEVICE_ID_BYTES = 8;
function constantTimeEqual(a, b) {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual2(left, right);
}
function mintToken() {
  return randomBytes3(TOKEN_BYTES).toString("base64url");
}
function mintDeviceId() {
  return randomBytes3(DEVICE_ID_BYTES).toString("hex");
}
function mintLinkId() {
  return randomBytes3(DEVICE_ID_BYTES).toString("hex");
}
function hashToken(signingKey, token) {
  return createHmac("sha256", signingKey).update(token).digest("hex");
}
function signSession(signingKey, claims) {
  const payload = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
  const signature = createHmac("sha256", signingKey).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}
function verifySession(signingKey, value, now) {
  const separator = value.lastIndexOf(".");
  if (separator <= 0) return void 0;
  const payload = value.slice(0, separator);
  const signature = value.slice(separator + 1);
  const expected = createHmac("sha256", signingKey).update(payload).digest("base64url");
  if (!constantTimeEqual(signature, expected)) return void 0;
  let claims;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return void 0;
  }
  if (typeof claims.subject !== "string") return void 0;
  if (typeof claims.issuedAt !== "number" || typeof claims.expiresAt !== "number") return void 0;
  if (now >= claims.expiresAt) return void 0;
  if (now < claims.issuedAt) return void 0;
  return claims;
}
function readCookie(header2, name2) {
  if (header2 === void 0) return void 0;
  for (const part of header2.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== name2) continue;
    return decodeURIComponent(part.slice(separator + 1).trim());
  }
  return void 0;
}
function readBearer(header2) {
  if (header2 === void 0) return void 0;
  const match = /^Bearer +(\S+)$/i.exec(header2.trim());
  return match?.[1];
}

// src/auth/pairing.ts
var PairingWindow = class {
  #current;
  /**
   * Issue a fresh code, replacing any outstanding one.
   * @param digits - length of the numeric code.
   * @param windowMs - how long it stays claimable.
   * @param now - current epoch millis.
   * @returns the new code.
   */
  issue(digits, windowMs, now) {
    let code = "";
    while (code.length < digits) code += String(randomInt(0, 10));
    this.#current = { code, expiresAt: now + windowMs };
    return this.#current;
  }
  /**
   * The outstanding code, if one is still claimable.
   * @param now - current epoch millis.
   * @returns the code, or undefined when none is outstanding or it expired.
   */
  peek(now) {
    if (this.#current === void 0) return void 0;
    if (now >= this.#current.expiresAt) {
      this.#current = void 0;
      return void 0;
    }
    return this.#current;
  }
  /**
   * Claim the outstanding code.
   *
   * Success consumes it, so a code intercepted in transit is worthless once
   * the intended device has used it — and an operator who sees an unexpected
   * "already paired" is being told the code leaked.
   * @param candidate - the code as presented.
   * @param now - current epoch millis.
   * @returns true when the code matched and has now been consumed.
   */
  claim(candidate, now) {
    const current = this.peek(now);
    if (current === void 0) return false;
    if (!constantTimeEqual(candidate, current.code)) return false;
    this.#current = void 0;
    return true;
  }
  /** Withdraw any outstanding code. */
  clear() {
    this.#current = void 0;
  }
};
function pairingPayload(parts) {
  const urls = parts.urls === void 0 ? void 0 : [.../* @__PURE__ */ new Set([parts.url, ...parts.urls])];
  return {
    v: 1,
    kind: "dsh-relay-pair",
    url: parts.url,
    ...urls !== void 0 && urls.length > 1 && { urls },
    ...parts.plainUrl !== void 0 && { plainUrl: parts.plainUrl },
    ...parts.fingerprint !== void 0 && { fingerprint: parts.fingerprint },
    code: parts.code.code,
    expiresAt: parts.code.expiresAt
  };
}

// src/auth/ratelimit.ts
var IDLE_EVICTION_MS = 36e5;
var WINDOW_MS = 6e4;
var Throttle = class {
  /**
   * @param limits.requestsPerMinute - requests one address may make per minute.
   * @param limits.maxFailures - failed sign-ins before lockout.
   * @param limits.lockoutMs - how long a lockout lasts.
   */
  constructor(limits) {
    this.limits = limits;
    this.#sweep = setInterval(() => {
      this.#evict();
    }, IDLE_EVICTION_MS);
    this.#sweep.unref();
  }
  limits;
  #addresses = /* @__PURE__ */ new Map();
  #sweep;
  /**
   * Counters for one address, created on first sight.
   * @param address - normalized source address.
   * @returns the live counters.
   */
  #for(address) {
    let counters = this.#addresses.get(address);
    if (counters === void 0) {
      counters = { requests: [], failures: 0, lockedUntil: 0 };
      this.#addresses.set(address, counters);
    }
    return counters;
  }
  /**
   * Record one request and report whether it exceeds the rate limit.
   * @param address - normalized source address.
   * @param now - current epoch millis.
   * @returns true when the request is over the limit and must be refused.
   */
  exceedsRate(address, now) {
    const counters = this.#for(address);
    const cutoff = now - WINDOW_MS;
    while (counters.requests.length > 0 && counters.requests[0] <= cutoff) counters.requests.shift();
    counters.requests.push(now);
    return counters.requests.length > this.limits.requestsPerMinute;
  }
  /**
   * Whether sign-in from this address is currently locked out.
   * @param address - normalized source address.
   * @param now - current epoch millis.
   * @returns epoch millis the lockout ends, or undefined when not locked.
   */
  lockedUntil(address, now) {
    const counters = this.#addresses.get(address);
    if (counters === void 0 || counters.lockedUntil <= now) return void 0;
    return counters.lockedUntil;
  }
  /**
   * Record a failed sign-in, locking the address out at the threshold.
   * @param address - normalized source address.
   * @param now - current epoch millis.
   */
  recordFailure(address, now) {
    const counters = this.#for(address);
    counters.failures += 1;
    if (counters.failures >= this.limits.maxFailures) {
      counters.failures = 0;
      counters.lockedUntil = now + this.limits.lockoutMs;
    }
  }
  /**
   * Clear the failure counter after a successful sign-in.
   * @param address - normalized source address.
   */
  recordSuccess(address) {
    const counters = this.#addresses.get(address);
    if (counters === void 0) return;
    counters.failures = 0;
    counters.lockedUntil = 0;
  }
  /** Drop counters for addresses that have gone quiet. */
  #evict() {
    const cutoff = Date.now() - IDLE_EVICTION_MS;
    for (const [address, counters] of this.#addresses) {
      const lastRequest = counters.requests.at(-1) ?? 0;
      if (lastRequest <= cutoff && counters.lockedUntil <= Date.now()) this.#addresses.delete(address);
    }
  }
  /** Stop the eviction sweep and drop every counter. */
  dispose() {
    clearInterval(this.#sweep);
    this.#addresses.clear();
  }
};

// src/auth/index.ts
var SESSION_COOKIE = "dsh_relay_session";
var DEVICE_COOKIE = "dsh_relay_device";
var PASSWORD_SUBJECT = "password";
var DEVICE_SUBJECT_PREFIX = "device:";
var FORWARDING_TELLS = ["forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip", "via"];
function isForwarded(headers) {
  return FORWARDING_TELLS.some((name2) => headers[name2] !== void 0);
}
var Authenticator = class {
  /**
   * @param store - the durable state store.
   * @param config - resolved plugin configuration.
   */
  constructor(store, config) {
    this.store = store;
    this.config = config;
    this.#throttle = new Throttle({
      requestsPerMinute: config.rateLimitPerMinute,
      maxFailures: config.maxFailedAttempts,
      lockoutMs: config.lockoutMs
    });
    this.#reindex();
  }
  store;
  config;
  /** token hash → device id, rebuilt from the store on construction and on every mutation. */
  #tokenIndex = /* @__PURE__ */ new Map();
  /** token hash → peer id, for tokens another relay presents to this one. */
  #peerIndex = /* @__PURE__ */ new Map();
  #throttle;
  #revocationListeners = /* @__PURE__ */ new Set();
  pairing = new PairingWindow();
  /** Outstanding device-to-browser handoff codes. */
  handoffs = new HandoffCodes();
  /** Rebuild the token lookup indexes from durable state. */
  #reindex() {
    const index = /* @__PURE__ */ new Map();
    for (const device of Object.values(this.store.state.devices)) {
      if (device.revokedAt !== void 0) continue;
      index.set(device.tokenHash, device.id);
    }
    this.#tokenIndex = index;
    const peers = /* @__PURE__ */ new Map();
    for (const peer of Object.values(this.store.state.peers)) {
      peers.set(peer.inboundTokenHash, peer.id);
    }
    this.#peerIndex = peers;
  }
  /** Whether a password has been set at all. */
  get hasPassword() {
    return this.store.state.password !== void 0;
  }
  /** Live, unrevoked devices, newest first. */
  get devices() {
    return Object.values(this.store.state.devices).filter((device) => device.revokedAt === void 0).toSorted((a, b) => b.createdAt - a.createdAt);
  }
  /** Linked computers, newest first. */
  get peers() {
    return Object.values(this.store.state.peers).toSorted((a, b) => b.createdAt - a.createdAt);
  }
  /**
   * Resolve a bearer token to a linked computer.
   *
   * This is a link-scoped credential, not a harness credential: it is accepted
   * only by the peer endpoints, never by the proxy or the operator routes.
   * @param token - the token as presented.
   * @returns the peer, or undefined when the token is unknown or the link is gone.
   */
  peerForToken(token) {
    const peerId = this.#peerIndex.get(hashToken(this.store.state.signingKey, token));
    if (peerId === void 0) return void 0;
    return this.store.state.peers[peerId];
  }
  /**
   * Resolve the linked computer behind an `Authorization: Bearer` header.
   * @param headers - the inbound request headers.
   * @returns the peer, or undefined when no valid link token was presented.
   */
  identifyPeer(headers) {
    const token = readBearer(headers.authorization);
    return token === void 0 ? void 0 : this.peerForToken(token);
  }
  /**
   * Record one request against the per-address rate limit.
   * @param address - normalized source address.
   * @param now - current epoch millis.
   * @returns true when the request is over the limit and must be refused.
   */
  exceedsRate(address, now) {
    return this.#throttle.exceedsRate(address, now);
  }
  /**
   * When an address's lockout expires, or undefined when it is not locked out.
   * @param address - the normalized source address.
   * @param now - current epoch millis.
   * @returns epoch millis the lockout lifts.
   */
  lockedUntil(address, now) {
    return this.#throttle.lockedUntil(address, now);
  }
  /**
   * Classify one request.
   * @param request - the request's headers, source address, and locality.
   * @param now - current epoch millis.
   * @returns the credential class and what it entitles the caller to.
   */
  identify(request, now) {
    const allowPrivileged = this.config.privilegedMethods === "allow-authenticated";
    if (request.local && !isForwarded(request.headers)) return { credential: "loopback", privileged: true };
    const bearer = readBearer(request.headers.authorization);
    if (bearer !== void 0) {
      const device = this.#deviceForToken(bearer, now);
      if (device !== void 0) {
        return { credential: "device", deviceId: device.id, privileged: allowPrivileged };
      }
    }
    const cookie = readCookie(request.headers.cookie, SESSION_COOKIE);
    if (cookie !== void 0) {
      const claims = verifySession(this.store.state.signingKey, cookie, now);
      if (claims?.subject === PASSWORD_SUBJECT) {
        return { credential: "session", privileged: allowPrivileged };
      }
    }
    const deviceCookie = readCookie(request.headers.cookie, DEVICE_COOKIE);
    if (deviceCookie !== void 0) {
      const claims = verifySession(this.store.state.signingKey, deviceCookie, now);
      const deviceId = claims?.subject.startsWith(DEVICE_SUBJECT_PREFIX) === true ? claims.subject.slice(DEVICE_SUBJECT_PREFIX.length) : void 0;
      const device = deviceId === void 0 ? void 0 : this.#liveDevice(deviceId, now);
      if (device !== void 0) {
        return { credential: "device-session", deviceId: device.id, privileged: allowPrivileged };
      }
    }
    if (this.config.compat.addressGrants && isGrantableAddress(request.address)) {
      const grant = this.store.state.grants[request.address];
      if (grant !== void 0 && now < grant.expiresAt && now >= grant.createdAt) {
        const device = this.store.state.devices[grant.deviceId];
        if (device !== void 0 && device.revokedAt === void 0) {
          return { credential: "address-grant", deviceId: grant.deviceId, privileged: false };
        }
      }
    }
    return { credential: "none", privileged: false };
  }
  /**
   * Resolve a bearer token to its device.
   * @param token - the token as presented.
   * @param now - current epoch millis.
   * @returns the device, or undefined when the token is unknown, revoked, or expired.
   */
  #deviceForToken(token, now) {
    const deviceId = this.#tokenIndex.get(hashToken(this.store.state.signingKey, token));
    if (deviceId === void 0) return void 0;
    return this.#liveDevice(deviceId, now);
  }
  /**
   * A device that is still paired: present, unrevoked, and unexpired.
   * @param deviceId - the device id.
   * @param now - current epoch millis.
   * @returns the device, or undefined when it may no longer authenticate.
   */
  #liveDevice(deviceId, now) {
    const device = Object.hasOwn(this.store.state.devices, deviceId) ? this.store.state.devices[deviceId] : void 0;
    if (device === void 0 || device.revokedAt !== void 0) return void 0;
    if (now >= device.expiresAt || now < device.createdAt) return void 0;
    return device;
  }
  /**
   * Mint a single-use handoff code for a paired device.
   *
   * The caller must already have proved the device with its bearer token; a
   * device session cannot mint one, so a cookie lifted out of a WebView cannot
   * renew itself past its own expiry.
   * @param deviceId - the device presenting its token.
   * @param next - same-origin landing path, already validated.
   * @param now - current epoch millis.
   * @returns the code and its expiry, or undefined when the device is not live.
   */
  openDeviceSession(deviceId, next, now) {
    if (this.#liveDevice(deviceId, now) === void 0) return void 0;
    return this.handoffs.issue(deviceId, next, now);
  }
  /**
   * Redeem a handoff code into a device-session cookie.
   *
   * The cookie lives no longer than a sign-in would (`sessionTtlMs`) and never
   * past the device token's own expiry, so a handoff cannot extend a device.
   * @param code - the code from the handoff URL.
   * @param now - current epoch millis.
   * @returns the cookie value, its expiry, the device, and where to land; or
   * undefined when the code is unknown, used, expired, or its device is gone.
   */
  enterDeviceSession(code, now) {
    const grant = this.handoffs.consume(code, now);
    if (grant === void 0) return void 0;
    const device = this.#liveDevice(grant.deviceId, now);
    if (device === void 0) return void 0;
    const expiresAt = Math.min(now + this.config.sessionTtlMs, device.expiresAt);
    return {
      cookie: signSession(this.store.state.signingKey, {
        subject: `${DEVICE_SUBJECT_PREFIX}${device.id}`,
        issuedAt: now,
        expiresAt
      }),
      expiresAt,
      deviceId: device.id,
      next: grant.next
    };
  }
  /**
   * Hear about revocations, to close what a request check cannot reach.
   *
   * Every request re-checks its credential, so a revoked device's next call is
   * refused on its own. An established WebSocket makes no further calls,
   * though; a listener holding one subscribes here and closes it.
   * @param listener - called after each revocation is durable.
   * @returns a function that unsubscribes.
   */
  onRevoked(listener) {
    this.#revocationListeners.add(listener);
    return () => {
      this.#revocationListeners.delete(listener);
    };
  }
  /** Tell every listener about one revocation; a throwing listener cannot stop the rest. */
  #announce(revocation) {
    for (const listener of this.#revocationListeners) {
      try {
        listener(revocation);
      } catch {
      }
    }
  }
  /**
   * Set or replace the sign-in password.
   * @param password - the new plaintext.
   * @returns resolution once the hash is durable.
   */
  async setPassword(password) {
    const record = await hashPassword(password);
    await this.store.update((draft) => {
      draft.password = record;
    });
  }
  /**
   * Verify a sign-in and mint a session cookie.
   * @param password - the plaintext as typed.
   * @param address - normalized source address, for the lockout counter.
   * @param now - current epoch millis.
   * @returns the cookie to set, or the reason the attempt was refused.
   */
  async signIn(password, address, now) {
    const record = this.store.state.password;
    if (record === void 0) return "no-password";
    if (this.#throttle.lockedUntil(address, now) !== void 0) return "locked-out";
    if (!await verifyPassword(record, password)) {
      this.#throttle.recordFailure(address, now);
      return "bad-password";
    }
    this.#throttle.recordSuccess(address);
    const expiresAt = now + this.config.sessionTtlMs;
    return {
      cookie: signSession(this.store.state.signingKey, { subject: "password", issuedAt: now, expiresAt }),
      expiresAt
    };
  }
  /**
   * Mint a browser session without a password.
   *
   * Only the cross-PC open handoff calls this, after the request proved it is
   * a linked computer presenting its link token. The result is the same
   * password-subject session a sign-in would produce, so the harness and the
   * relay treat it identically from then on.
   * @param now - current epoch millis.
   * @returns the cookie to set and when it expires.
   */
  sessionGrant(now) {
    const expiresAt = now + this.config.sessionTtlMs;
    return {
      cookie: signSession(this.store.state.signingKey, { subject: "password", issuedAt: now, expiresAt }),
      expiresAt
    };
  }
  /**
   * Enrol a device against the outstanding pairing code.
   * @param options.code - the code as presented.
   * @param options.name - the device label to record.
   * @param options.address - normalized source address.
   * @param now - current epoch millis.
   * @returns the minted token and its device, or undefined when the code did not match.
   */
  async pair(options, now) {
    if (this.#throttle.lockedUntil(options.address, now) !== void 0) return "locked-out";
    if (!this.pairing.claim(options.code, now)) {
      this.#throttle.recordFailure(options.address, now);
      return void 0;
    }
    this.#throttle.recordSuccess(options.address);
    const token = mintToken();
    const device = {
      id: mintDeviceId(),
      name: options.name.slice(0, 64) || "device",
      tokenHash: hashToken(this.store.state.signingKey, token),
      createdAt: now,
      expiresAt: now + this.config.deviceTokenTtlMs,
      lastAddress: options.address
    };
    await this.store.update((draft) => {
      draft.devices[device.id] = device;
      if (this.config.compat.addressGrants && isGrantableAddress(options.address)) {
        draft.grants[options.address] = {
          address: options.address,
          deviceId: device.id,
          createdAt: now,
          expiresAt: now + this.config.compat.addressGrantTtlMs
        };
      }
    });
    this.#reindex();
    return { token, device };
  }
  /**
   * Accept a computer link claimed with the outstanding pairing code.
   *
   * The caller is another relay's operator, holding a code this machine issued.
   * It hands over the token it will accept calls on (`callbackToken`); this
   * relay mints the token the peer presents here and returns it. Success
   * consumes the code, exactly like device pairing.
   * @param options.code - the code as presented.
   * @param options.name - the peer's label.
   * @param options.url - the peer's reachable origin, already validated as https.
   * @param options.fingerprint - the peer's certificate pin, already validated.
   * @param options.callbackToken - token this relay will present to the peer.
   * @param options.address - normalized source address, for the lockout counter.
   * @param now - current epoch millis.
   * @returns the recorded peer and the token its operator must keep, or the reason it failed.
   */
  async pairComputer(options, now) {
    if (this.#throttle.lockedUntil(options.address, now) !== void 0) return "locked-out";
    if (!this.pairing.claim(options.code, now)) {
      this.#throttle.recordFailure(options.address, now);
      return void 0;
    }
    this.#throttle.recordSuccess(options.address);
    const inboundToken = mintToken();
    const peer = {
      id: mintDeviceId(),
      linkId: mintLinkId(),
      name: options.name.slice(0, 64) || "PC",
      url: options.url,
      fingerprint: options.fingerprint,
      inboundTokenHash: hashToken(this.store.state.signingKey, inboundToken),
      outboundToken: options.callbackToken,
      createdAt: now,
      lastAddress: options.address
    };
    await this.store.update((draft) => {
      draft.peers[peer.id] = peer;
    });
    this.#reindex();
    return { peer, token: inboundToken };
  }
  /**
   * Record a link this relay initiated, after the peer accepted it.
   * @param input - names and tokens already exchanged with the peer.
   * @param now - current epoch millis.
   * @returns the recorded peer.
   */
  async recordPeer(input, now) {
    const peer = {
      id: mintDeviceId(),
      linkId: input.linkId,
      name: input.name.slice(0, 64) || "PC",
      url: input.url,
      fingerprint: input.fingerprint,
      inboundTokenHash: hashToken(this.store.state.signingKey, input.inboundToken),
      outboundToken: input.outboundToken,
      createdAt: now,
      lastAddress: input.address
    };
    await this.store.update((draft) => {
      draft.peers[peer.id] = peer;
    });
    this.#reindex();
    return peer;
  }
  /**
   * Drop one link, on this side only. The peer learns on its next call, which
   * stops authenticating, and shows the link as gone.
   * @param peerId - the peer to unlink.
   * @returns true when a link was removed.
   */
  async removePeer(peerId) {
    if (this.store.state.peers[peerId] === void 0) return false;
    await this.store.update((draft) => {
      delete draft.peers[peerId];
    });
    this.#reindex();
    return true;
  }
  /**
   * Record that a peer was reachable, from either direction.
   * @param peerId - the peer.
   * @param address - source address of its call, when it called this relay.
   * @param now - current epoch millis.
   * @returns resolution once the record is durable.
   */
  async touchPeer(peerId, address, now) {
    const peer = this.store.state.peers[peerId];
    if (peer === void 0) return;
    const fresh = (peer.lastSeenAt ?? 0) > now - 6e4 && (address === void 0 || peer.lastAddress === address);
    if (fresh) return;
    await this.store.update((draft) => {
      const record = draft.peers[peerId];
      if (record === void 0) return;
      record.lastSeenAt = now;
      if (address !== void 0) record.lastAddress = address;
    });
  }
  /**
   * Refresh a device's grant after an accepted request from a new address.
   * @param deviceId - the device.
   * @param address - normalized source address.
   * @param now - current epoch millis.
   * @returns resolution once the record is durable.
   */
  async touch(deviceId, address, now) {
    const device = this.store.state.devices[deviceId];
    if (device === void 0) return;
    if (device.lastAddress === address && (device.lastSeenAt ?? 0) > now - 6e4) return;
    await this.store.update((draft) => {
      const record = draft.devices[deviceId];
      if (record === void 0) return;
      record.lastSeenAt = now;
      record.lastAddress = address;
      if (this.config.compat.addressGrants && isGrantableAddress(address)) {
        draft.grants[address] = {
          address,
          deviceId,
          createdAt: now,
          expiresAt: now + this.config.compat.addressGrantTtlMs
        };
      }
    });
  }
  /**
   * Revoke one device and every grant it created.
   * @param deviceId - the device to revoke.
   * @param now - current epoch millis.
   * @returns true when a live device was revoked.
   */
  async revoke(deviceId, now) {
    const device = Object.hasOwn(this.store.state.devices, deviceId) ? this.store.state.devices[deviceId] : void 0;
    if (device === void 0 || device.revokedAt !== void 0) return false;
    await this.store.update((draft) => {
      const record = draft.devices[deviceId];
      if (record !== void 0) record.revokedAt = now;
      for (const [address, grant] of Object.entries(draft.grants)) {
        if (grant.deviceId === deviceId) delete draft.grants[address];
      }
    });
    this.#reindex();
    this.handoffs.revokeDevice(deviceId);
    this.#announce({ kind: "device", deviceId });
    return true;
  }
  /**
   * Rotate the signing key, invalidating every cookie and every device token.
   *
   * Device records are dropped rather than kept with dead hashes: a token hash
   * is keyed by the signing key, so after rotation none of them could ever
   * match again and leaving them would only misreport what is enrolled.
   * @returns resolution once the new key is durable.
   */
  async signOutEverywhere() {
    const { randomBytes: randomBytes7 } = await import("node:crypto");
    await this.store.update((draft) => {
      draft.signingKey = randomBytes7(32).toString("base64url");
      draft.devices = {};
      draft.grants = {};
      draft.peers = {};
    });
    this.#reindex();
    this.pairing.clear();
    this.handoffs.clear();
    this.#announce({ kind: "everyone" });
  }
  /** Stop the throttle sweep. */
  dispose() {
    this.#throttle.dispose();
    this.pairing.clear();
    this.handoffs.clear();
    this.#revocationListeners.clear();
  }
};

// src/config.ts
import z from "@deepseek-ai/schemastery";
var Config = z.object({
  bind: z.string().default("0.0.0.0").description("Listen address of the primary (TLS) listener.").volatile(),
  port: z.natural().max(65535).default(3443).description("Listen port of the primary listener.").volatile(),
  stateDir: z.string().required(),
  trustedHosts: z.array(String).default([]).description("Extra authorities this relay answers to, beyond those derived from its bind.").volatile(),
  publicHostnames: z.array(String).default([]).description("Extra certificate names and pairing authorities, for a port-forwarded deployment.").volatile(),
  tls: z.union(["self-signed", "files", "off"]).default("self-signed").description("Transport posture of the primary listener.").volatile(),
  tlsCertPath: z.string().default("").description('Certificate path, required when tls is "files".').volatile(),
  tlsKeyPath: z.string().default("").description('Private key path, required when tls is "files".').volatile(),
  auth: z.union(["password", "device-token", "both"]).default("both").description("Credential classes the relay accepts.").volatile(),
  sessionTtlMs: z.natural().min(6e4).default(432e5).description("Lifetime of a browser sign-in cookie, in milliseconds.").volatile(),
  deviceTokenTtlMs: z.natural().min(6e4).default(2592e6).description("Lifetime of a paired device token, in milliseconds.").volatile(),
  pairingWindowMs: z.natural().min(1e4).default(3e5).description("How long a pairing code stays claimable, in milliseconds.").volatile(),
  pairingCodeLength: z.natural().min(6).max(12).default(8).description("Digits in a numeric pairing passcode.").volatile(),
  maxFailedAttempts: z.natural().min(1).default(5).description("Failed sign-ins from one address before it is locked out.").volatile(),
  lockoutMs: z.natural().min(1e3).default(9e5).description("Lockout duration after maxFailedAttempts, in milliseconds.").volatile(),
  rateLimitPerMinute: z.natural().min(1).default(600).description("Requests per minute per source address, across every path.").volatile(),
  privilegedMethods: z.union(["allow-authenticated", "loopback-only"]).default("allow-authenticated").description("Whether an authenticated remote client reaches the harness configuration plane.").volatile(),
  uiSyncSettings: z.boolean().default(true).description("Under loopback-only, still let signed-in devices read and write the ui-sync settings namespace.").volatile(),
  peersEnabled: z.boolean().default(true).description("Allow linking with another PC as a computer, in either direction.").volatile(),
  peerTimeoutMs: z.natural().min(500).default(2e3).description("Deadline for one call to a linked computer, in milliseconds.").volatile(),
  extraProxyPaths: z.array(String).default([]).description('Path prefixes proxied beyond the built-in set; each must start with "/".').volatile(),
  proxyTimeoutMs: z.natural().min(1e3).default(12e4).description("Upstream response deadline for a proxied request, in milliseconds.").volatile(),
  compat: z.object({
    addressGrants: z.boolean().default(true).description("Accept requests from an address a paired device was last seen on. Not authentication.").volatile(),
    addressGrantTtlMs: z.natural().min(6e4).default(864e5).description("Lifetime of one address grant, in milliseconds.").volatile(),
    plainPort: z.natural().max(65535).default(0).description("Extra plain-HTTP listener port for clients that cannot speak TLS. Zero disables it.").volatile()
  }),
  uiLink: z.boolean().default(true).description("Add a link to the relay pages into the harness web UI.").volatile(),
  mdns: z.boolean().default(true).description("Advertise _dsh._tcp over mDNS.").volatile(),
  mdnsName: z.string().default("").description("Service name used in the mDNS advertisement; empty derives one from the hostname.").volatile()
});
function plainConfig(config) {
  return {
    bind: config.bind.get(),
    port: config.port.get(),
    stateDir: config.stateDir,
    // A volatile array handle yields a readonly snapshot, and `Config` declares
    // these mutable so the rest of the plugin can keep treating them as data.
    trustedHosts: [...config.trustedHosts.get()],
    publicHostnames: [...config.publicHostnames.get()],
    tls: config.tls.get(),
    tlsCertPath: config.tlsCertPath.get(),
    tlsKeyPath: config.tlsKeyPath.get(),
    auth: config.auth.get(),
    sessionTtlMs: config.sessionTtlMs.get(),
    deviceTokenTtlMs: config.deviceTokenTtlMs.get(),
    pairingWindowMs: config.pairingWindowMs.get(),
    pairingCodeLength: config.pairingCodeLength.get(),
    maxFailedAttempts: config.maxFailedAttempts.get(),
    lockoutMs: config.lockoutMs.get(),
    rateLimitPerMinute: config.rateLimitPerMinute.get(),
    privilegedMethods: config.privilegedMethods.get(),
    uiSyncSettings: config.uiSyncSettings.get(),
    peersEnabled: config.peersEnabled.get(),
    peerTimeoutMs: config.peerTimeoutMs.get(),
    extraProxyPaths: [...config.extraProxyPaths.get()],
    proxyTimeoutMs: config.proxyTimeoutMs.get(),
    compat: {
      addressGrants: config.compat.addressGrants.get(),
      addressGrantTtlMs: config.compat.addressGrantTtlMs.get(),
      plainPort: config.compat.plainPort.get()
    },
    uiLink: config.uiLink.get(),
    mdns: config.mdns.get(),
    mdnsName: config.mdnsName.get()
  };
}
function assertCoherent(config) {
  if (config.tls === "files" && (config.tlsCertPath === "" || config.tlsKeyPath === "")) {
    throw new Error('dsh-relay: tls "files" requires both tlsCertPath and tlsKeyPath');
  }
  if (config.compat.plainPort !== 0 && config.compat.plainPort === config.port) {
    throw new Error("dsh-relay: compat.plainPort must differ from port");
  }
  for (const path of config.extraProxyPaths) {
    if (!path.startsWith("/")) {
      throw new Error(`dsh-relay: extraProxyPaths entry ${JSON.stringify(path)} must start with "/"`);
    }
  }
}

// src/badge.ts
var ELEMENT_ID = "dsh-relay-link";
var TARGET_PATH = "/relay/devices";
var BADGE_ATTRIBUTE = "data-dsh-relay-badge";
var MARKUP = `<a id="${ELEMENT_ID}" href="${TARGET_PATH}" title="dsh-relay \u2014 pairing, devices, and password">
<svg width="14" height="14" viewBox="0 0 22 22" fill="none" aria-hidden="true"><circle cx="11" cy="11" r="2.4" fill="currentColor"/><path d="M6.6 6.6a6.2 6.2 0 0 0 0 8.8M15.4 6.6a6.2 6.2 0 0 1 0 8.8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
<span>Relay</span></a>
<style>
#${ELEMENT_ID} {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 2147483000;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border-radius: 14px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.1));
  background: var(--dsw-alias-bg-layer-2, #fff);
  color: var(--dsw-alias-label-secondary, #61666b);
  font: 12px/18px var(--dsw-font-family, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif);
  text-decoration: none;
  box-shadow: var(--dsw-shadow-lv1, 0 2px 4px 0 rgba(0, 0, 0, 0.05));
  opacity: 0.75;
  transition: opacity 0.2s var(--ds-ease-in-out, cubic-bezier(0.4, 0, 0.2, 1)),
    background 0.2s var(--ds-ease-in-out, cubic-bezier(0.4, 0, 0.2, 1));
}
#${ELEMENT_ID}:hover, #${ELEMENT_ID}:focus-visible {
  opacity: 1;
  color: var(--dsw-alias-label-primary, #0f1115);
  background: var(--dsw-alias-interactive-bg-hover, rgba(38, 49, 72, 0.06));
}
@media (prefers-reduced-motion: reduce) { #${ELEMENT_ID} { transition: none; } }
html[${BADGE_ATTRIBUTE}="off"] #${ELEMENT_ID} { display: none !important; }
</style>`;
function injectRelayLink(html) {
  if (html.includes(ELEMENT_ID)) return html;
  const close = html.lastIndexOf("</body>");
  if (close < 0) return html;
  return `${html.slice(0, close)}${MARKUP}
${html.slice(close)}`;
}

// src/harness-session.ts
import { createHash, createHmac as createHmac2, randomBytes as randomBytes4 } from "node:crypto";
var RECORD_KEY = "client-connection/browser-session";
var COOKIE_PREFIX = "dsh-auth-";
var COOKIE_PAYLOAD_VERSION = 1;
var STORED_SECRET_VERSION = 1;
var SECRET_BYTES = 32;
var NONCE_BYTES = 16;
var LIFETIME_MS = 6e4;
function encodeBase64Url(value) {
  return Buffer.from(value).toString("base64").replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function readSecret(record) {
  if (!isRecord(record) || record.kind !== "grant" || !isRecord(record.payload)) return void 0;
  if (record.payload.version !== STORED_SECRET_VERSION) return void 0;
  const secret = record.payload.secret;
  if (typeof secret !== "string") return void 0;
  const decoded = Buffer.from(secret.replaceAll("-", "+").replaceAll("_", "/"), "base64");
  return decoded.byteLength === SECRET_BYTES ? decoded : void 0;
}
function cookieName(authority) {
  return COOKIE_PREFIX + encodeBase64Url(createHash("sha256").update(authority).digest());
}
var HarnessSession = class _HarnessSession {
  constructor(secret, nonce = encodeBase64Url(randomBytes4(NONCE_BYTES))) {
    this.secret = secret;
    this.nonce = nonce;
  }
  secret;
  nonce;
  /**
   * Load the harness's cookie-signing secret.
   *
   * @param ctx - plugin context; `ctx.credentials` is the harness's own store.
   * @returns a minter, or undefined when the store holds no such secret yet.
   */
  static async load(ctx) {
    const credentials = ctx.get("credentials");
    if (credentials?.readRecord === void 0) return void 0;
    const record = await credentials.readRecord(RECORD_KEY).catch(() => void 0);
    const secret = readSecret(record);
    return secret === void 0 ? void 0 : new _HarnessSession(secret);
  }
  /**
   * A minter backed by a secret of the caller's choosing. Tests only.
   * @param secret - a 32-byte signing secret.
   * @returns a minter over that secret.
   */
  static forTesting(secret = randomBytes4(SECRET_BYTES)) {
    return new _HarnessSession(secret);
  }
  /**
   * The `Cookie` header value proving a browser session for [authority].
   * @param authority - the upstream `host:port` this request will carry.
   * @returns one `name=value` pair, ready to send as `Cookie`.
   */
  cookieFor(authority) {
    const issuedAt = Date.now();
    const expiresAt = issuedAt + LIFETIME_MS;
    const body = encodeBase64Url(Buffer.from(JSON.stringify({
      version: COOKIE_PAYLOAD_VERSION,
      deviceKind: "unknown",
      nonce: this.nonce,
      authority,
      issuedAt,
      expiresAt
    }), "utf8"));
    const signature = encodeBase64Url(createHmac2("sha256", this.secret).update(body).digest());
    return `${cookieName(authority)}=v1.${body}.${signature}`;
  }
};
var HarnessSessionResolver = class {
  /**
   * @param ctx - plugin context; `ctx.credentials` is the harness's own store.
   * @param onAvailable - called once, when the secret is first found.
   */
  constructor(ctx, onAvailable = () => void 0) {
    this.ctx = ctx;
    this.onAvailable = onAvailable;
  }
  ctx;
  onAvailable;
  #session;
  #pending;
  /** Whether a session has been found, so forwarded requests authenticate. */
  get available() {
    return this.#session !== void 0;
  }
  /**
   * The current minter, reading the store while none has been found.
   * @returns the minter, or undefined while the harness has no such secret.
   */
  async current() {
    if (this.#session !== void 0) return this.#session;
    this.#pending ??= HarnessSession.load(this.ctx).catch(() => void 0).finally(() => {
      this.#pending = void 0;
    });
    const found = await this.#pending;
    if (found !== void 0 && this.#session === void 0) {
      this.#session = found;
      this.onAvailable();
    }
    return this.#session;
  }
  /**
   * The `Cookie` header value for [authority].
   * @param authority - the upstream `host:port` this request will carry.
   * @returns one `name=value` pair, or undefined while unauthenticated.
   */
  async cookieFor(authority) {
    return (await this.current())?.cookieFor(authority);
  }
};

// src/harness-origin.ts
var DISCOVERY_PATH = "/relay/health";
function harnessOriginAction(request, loopbackPeer) {
  if (!loopbackPeer || !harnessOriginTrusted(request)) return "refuse";
  const method = request.method ?? "GET";
  const isRead = method === "GET" || method === "HEAD";
  if (!isRead) return "serve";
  const accept = request.headers.accept ?? "";
  if (accept.includes("text/html")) return "serve";
  const path = (request.url ?? "/").split("?", 1)[0];
  return path === DISCOVERY_PATH ? "redirect" : "serve";
}
function harnessOriginTrusted(request) {
  const authority = typeof request.headers.host === "string" ? request.headers.host : "";
  if (!isLoopbackAuthority(authority)) return false;
  const origin = request.headers.origin;
  if (typeof origin === "string" && !allowedOrigin(origin)) return false;
  const site = request.headers["sec-fetch-site"];
  if (typeof site === "string" && site === "cross-site") return false;
  return true;
}
function isLoopbackAuthority(authority) {
  const hostname3 = authority.replace(/:\d+$/, "").replace(/^\[/, "").replace(/\]$/, "");
  return isLoopbackHostname(hostname3);
}
function allowedOrigin(origin) {
  if (origin === "null") return false;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol === "dsh-app:") return true;
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    return isLoopbackHostname(parsed.hostname);
  } catch {
    return false;
  }
}

// src/mdns.ts
import { hostname } from "node:os";
var SERVICE_TYPE = "dsh";
async function advertise(advertisement, onError) {
  let bonjour;
  try {
    const module = await import("bonjour-service");
    bonjour = new module.Bonjour();
  } catch (error) {
    onError(`mDNS unavailable: ${String(error)}`);
    return async () => void 0;
  }
  try {
    const service = bonjour.publish({
      // The port is part of the default name because a name collision on the
      // network is reported as a failure, and two relays on one machine — a
      // second harness, or one being tested beside another — are ordinary.
      name: advertisement.name === "" ? `DSH Relay on ${hostname()} (${String(advertisement.port)})` : advertisement.name,
      type: SERVICE_TYPE,
      port: advertisement.port,
      txt: {
        v: "1",
        relay: "dsh-relay",
        tls: advertisement.tls,
        ...advertisement.plainPort !== void 0 && { plain: String(advertisement.plainPort) },
        ...advertisement.fingerprint !== void 0 && { pin: advertisement.fingerprint }
      }
    });
    service.on("error", (error) => {
      onError(`mDNS advertisement failed, continuing without it: ${String(error)}`);
    });
  } catch (error) {
    onError(`mDNS publish failed: ${String(error)}`);
    bonjour.destroy();
    return async () => void 0;
  }
  return async () => {
    await new Promise((resolve2) => {
      bonjour.unpublishAll(() => {
        resolve2();
      });
    });
    bonjour.destroy();
  };
}

// src/origins.ts
import { networkInterfaces as networkInterfaces2 } from "node:os";
var VIRTUAL = /(vEthernet|Hyper-V|WSL|Virtual|VMware|VirtualBox|Docker|Bluetooth|Loopback|Tailscale|ZeroTier|Radmin|TAP|TUN|VPN)/i;
var PHYSICAL = /(Wi-?Fi|WLAN|Wireless|Ethernet|LAN)/i;
var FRIENDLY_NAMES = [
  [/WSL/i, "WSL"],
  [/Docker/i, "Docker"],
  [/Hyper-?V|vEthernet/i, "Hyper-V"],
  [/VirtualBox/i, "VirtualBox"],
  [/VMware/i, "VMware"],
  [/ZeroTier/i, "ZeroTier"],
  [/Radmin/i, "Radmin"],
  [/Bluetooth/i, "Bluetooth"],
  [/Wi-?Fi|WLAN|Wireless/i, "Wi-Fi"],
  [/Ethernet/i, "Ethernet"],
  [/TAP|TUN|VPN/i, "VPN"]
];
var TAILSCALE_V4_FIRST = 100;
var TAILSCALE_V4_SECOND_MIN = 64;
var TAILSCALE_V4_SECOND_MAX = 127;
var TAILSCALE_V6 = /^fd7a:115c:a1e0:/i;
function pairingOrigins(interfaces, scheme, port) {
  const scored = [];
  for (const [name2, entries] of Object.entries(interfaces)) {
    const list = entries ?? [];
    const adapterVerified = list.some((entry) => TAILSCALE_V6.test(entry.address));
    for (const entry of list) {
      if (entry.internal === true) continue;
      if (!routable(entry.address)) continue;
      const rank = entry.address.startsWith("169.254.") ? 3 : VIRTUAL.test(name2) ? 2 : PHYSICAL.test(name2) ? 0 : 1;
      const family = entry.family === "IPv4" || entry.family === "4" ? "IPv4" : "IPv6";
      const tailscale = isTailscaleAddress(name2, entry.address, adapterVerified);
      scored.push({
        candidate: {
          origin: `${scheme}://${formatHost(entry.address)}:${String(port)}`,
          address: entry.address,
          interfaceName: name2,
          family,
          tailscale,
          label: labelFor(name2, entry.address, tailscale)
        },
        score: rank * 10 + (family === "IPv4" ? 0 : 1)
      });
    }
  }
  scored.sort((left, right) => left.score - right.score);
  return dedupe(scored.map((entry) => entry.candidate));
}
function isTailscaleAddress(name2, address, adapterVerified = false) {
  if (TAILSCALE_V6.test(address)) return true;
  if (!isTailscaleV4(address)) return false;
  return adapterVerified || /tailscale/i.test(name2);
}
function pairingOriginOptions(origin, candidates) {
  if (isLoopbackOrigin(origin)) return candidates.length > 0 ? dedupe(candidates) : [syntheticAddress(origin)];
  const current = candidates.find((candidate) => candidate.origin === origin) ?? syntheticAddress(origin);
  return dedupe([current, ...candidates]);
}
function isLoopbackOrigin(origin) {
  try {
    return isLoopbackHostname(new URL(origin).hostname.replace(/^\[|\]$/g, ""));
  } catch {
    return false;
  }
}
function routable(address) {
  if (address === "") return false;
  if (address.startsWith("127.") || address === "::1") return false;
  if (/^fe80:/i.test(address)) return false;
  return true;
}
function formatHost(address) {
  return address.includes(":") ? `[${address}]` : address;
}
function labelFor(name2, address, tailscale) {
  if (tailscale) return `Tailscale \u2014 ${address}`;
  if (address.startsWith("169.254.")) {
    return /tailscale/i.test(name2) ? `Link-local (Tailscale) \u2014 ${address}` : `Link-local \u2014 ${address}`;
  }
  if (/tailscale/i.test(name2)) return `Tailscale (unverified) \u2014 ${address}`;
  return `${friendlyName(name2)} \u2014 ${address}`;
}
function friendlyName(name2) {
  for (const [pattern, label] of FRIENDLY_NAMES) {
    if (pattern.test(name2)) return label;
  }
  const trimmed = name2.replace(/\s*\(.*\)\s*$/, "").trim();
  return trimmed === "" ? "Network" : trimmed;
}
function syntheticAddress(origin) {
  try {
    const url = new URL(origin);
    const address = url.hostname.replace(/^\[|\]$/g, "");
    return {
      origin,
      address,
      interfaceName: "",
      family: address.includes(":") ? "IPv6" : "IPv4",
      tailscale: false,
      label: `This address \u2014 ${address}`
    };
  } catch {
    return { origin, address: origin, interfaceName: "", family: "IPv4", tailscale: false, label: origin };
  }
}
function dedupe(entries) {
  const seen = /* @__PURE__ */ new Set();
  const unique = [];
  for (const entry of entries) {
    if (seen.has(entry.origin)) continue;
    seen.add(entry.origin);
    unique.push(entry);
  }
  return unique;
}
function isTailscaleV4(address) {
  const parts = address.split(".");
  if (parts.length !== 4) return false;
  if (parts[0] !== String(TAILSCALE_V4_FIRST)) return false;
  const second = Number(parts[1]);
  if (!Number.isInteger(second)) return false;
  return second >= TAILSCALE_V4_SECOND_MIN && second <= TAILSCALE_V4_SECOND_MAX;
}
var systemInterfaces = networkInterfaces2;

// src/paths.ts
import { homedir } from "node:os";
import { join, resolve } from "node:path";
var DEFAULT_HOME_DIR = ".dsh";
var HOME_ENV = "DSH_HOME";
var RELAY_DIR = "relay";
function expandHomePath(path) {
  if (path === "~") return homedir();
  if (path.startsWith("~/") || path.startsWith("~\\")) return join(homedir(), path.slice(2));
  return path;
}
function relayStateDir(ctx, configured) {
  if (configured !== void 0 && configured.trim().length > 0) {
    return resolve(expandHomePath(configured));
  }
  const provided = ctx.get("dshHomePath");
  if (typeof provided === "function") return provided(RELAY_DIR);
  const fromEnv = process.env[HOME_ENV];
  const home = fromEnv !== void 0 && fromEnv.trim().length > 0 ? fromEnv : join(homedir(), DEFAULT_HOME_DIR);
  return join(resolve(expandHomePath(home)), RELAY_DIR);
}

// src/settings-section.ts
var FIBER_DISPOSED = 4;
var FIBER_UNLOADING = 5;
var VOLATILE_UPDATE = "loader/volatile-update";
function isUnloading(ctx) {
  const state = ctx.fiber.state;
  return state === FIBER_UNLOADING || state === FIBER_DISPOSED;
}
function followSettings(ctx, onChange) {
  const events = ctx;
  events.on(VOLATILE_UPDATE, () => {
    if (isUnloading(ctx)) return;
    onChange();
  });
}

// src/secure-context.ts
var ELEMENT_ID2 = "dsh-relay-secure-context";
var SCRIPT = `(function(){try{
var c=globalThis.crypto;
if(!c||typeof c.randomUUID==='function'||typeof c.getRandomValues!=='function')return;
var mint=function(){
var b=c.getRandomValues(new Uint8Array(16));
b[6]=(b[6]&0x0f)|0x40;b[8]=(b[8]&0x3f)|0x80;
var h='';for(var i=0;i<16;i++)h+=(b[i]+0x100).toString(16).slice(1);
return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20)};
try{Object.defineProperty(c,'randomUUID',{value:mint,configurable:true,writable:true})}
catch(e){c.randomUUID=mint}
}catch(e){}})()`;
var MARKUP2 = `<script id="${ELEMENT_ID2}">${SCRIPT}</script>`;
function injectSecureContextShim(html) {
  if (html.includes(ELEMENT_ID2)) return html;
  const open = /<head(?:\s[^>]*)?>/i.exec(html) ?? /<body(?:\s[^>]*)?>/i.exec(html);
  if (open === null) return html;
  const at = open.index + open[0].length;
  return `${html.slice(0, at)}${MARKUP2}${html.slice(at)}`;
}

// src/server.ts
import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";

// src/privileged.ts
var PRIVILEGED_METHODS = /* @__PURE__ */ new Set([
  // ---- agent-preset authoring
  "agentPresets/read",
  "agentPresets/copy",
  "agentPresets/deletePreset",
  "agentPreset.read",
  "agentPreset.copy",
  "agentPreset.openDocument",
  "agentPreset.remove",
  // ---- host desktop and filesystem
  "directoryPicker/pick",
  "directoryPicker/list",
  "directoryPicker/createDirectory",
  "session/openWorkspacePath",
  "host.pickDirectory",
  "host.openPath",
  "host.listDirectory",
  "host.createDirectory",
  // ---- configuration plane
  "settings/describe",
  "settings/update",
  "settings/replace",
  "settings/mutate",
  "settings/openSettingsDocument",
  "settings/openAgentPresetDirectory",
  "settings.describe",
  "settings.openDocument",
  "settings.update",
  "settings.replace",
  "settings.mutate",
  // ---- secret store
  "credentials/describe",
  "credentials/set",
  "credentials/unset",
  "credentials.describe",
  "credentials.set",
  "credentials.unset",
  // ---- outbound probe carrying a draft credential
  "llm/discoverModels",
  "llm.discoverModels"
]);
function apiMethodOf(pathname) {
  return pathname.startsWith("/api/") ? pathname.slice("/api/".length) : void 0;
}
function isPinnedMethod(pathname, allowed) {
  if (allowed) return false;
  const method = apiMethodOf(pathname);
  return method !== void 0 && PRIVILEGED_METHODS.has(method);
}
var REMOTE_SETTINGS_NAMESPACE = "ui-sync";
function scopedSettingsMethod(pathname) {
  const method = apiMethodOf(pathname);
  return method === "settings/describe" || method === "settings/mutate" ? method : void 0;
}

// src/proxy/http.ts
import { request as httpRequest } from "node:http";

// src/proxy/rewrite.ts
var HOP_BY_HOP = /* @__PURE__ */ new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade"
]);
var RELAY_ONLY = /* @__PURE__ */ new Set(["authorization", "cookie"]);
function upstreamHeaders(headers, loopbackAuthority2, options = {}) {
  const dropped = new Set(HOP_BY_HOP);
  if (options.keepUpgrade === true) {
    dropped.delete("connection");
    dropped.delete("upgrade");
  }
  const connection = headers.connection;
  if (typeof connection === "string" && options.keepUpgrade !== true) {
    for (const name2 of connection.split(",")) dropped.add(name2.trim().toLowerCase());
  }
  const out = {};
  for (const [name2, value] of Object.entries(headers)) {
    if (value === void 0) continue;
    const lower = name2.toLowerCase();
    if (dropped.has(lower) || RELAY_ONLY.has(lower)) continue;
    if (lower === "host" || lower === "origin" || lower === "referer") continue;
    out[lower] = value;
  }
  out.host = loopbackAuthority2;
  if (options.cookie !== void 0) out.cookie = options.cookie;
  if (headers.origin !== void 0) out.origin = `http://${loopbackAuthority2}`;
  if (headers.referer !== void 0) out.referer = `http://${loopbackAuthority2}/`;
  return out;
}
function downstreamHeaders(headers) {
  const out = {};
  for (const [name2, value] of Object.entries(headers)) {
    if (value === void 0) continue;
    if (HOP_BY_HOP.has(name2.toLowerCase())) continue;
    out[name2] = value;
  }
  return out;
}
function normalizeAddress(address) {
  if (address === void 0) return "";
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address);
  return (mapped?.[1] ?? address).toLowerCase();
}

// src/proxy/http.ts
function loopbackAuthority(target) {
  return `${target.host}:${String(target.port)}`;
}
async function forward(req, res, target) {
  const authority = loopbackAuthority(target);
  const cookie = await target.session?.cookieFor(authority);
  if (req.destroyed) return;
  await new Promise((resolve2) => {
    const upstream = httpRequest({
      host: target.host,
      port: target.port,
      method: req.method ?? "GET",
      path: req.url ?? "/",
      headers: upstreamHeaders(req.headers, authority, { cookie }),
      // Each proxied request gets its own socket rather than sharing the
      // global agent's pool, so one stalled streaming response cannot hold a
      // slot another request is waiting for.
      agent: false
    });
    upstream.setTimeout(target.timeoutMs, () => {
      upstream.destroy(new Error("dsh-relay: upstream timed out"));
    });
    const fail = (status, message) => {
      if (!res.headersSent) {
        res.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
        res.end(message);
      } else {
        res.destroy();
      }
      resolve2();
    };
    upstream.on("error", () => {
      fail(502, "upstream unavailable");
    });
    upstream.on("response", (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode ?? 502, downstreamHeaders(upstreamRes.headers));
      upstreamRes.pipe(res);
      upstreamRes.on("error", () => {
        res.destroy();
      });
      res.on("close", () => {
        upstreamRes.destroy();
      });
      upstreamRes.on("end", () => {
        resolve2();
      });
    });
    res.on("close", () => {
      upstream.destroy();
    });
    req.on("error", () => {
      upstream.destroy();
    });
    req.pipe(upstream);
  });
}

// src/proxy/scoped-settings.ts
import { request as httpRequest2 } from "node:http";

// src/wire.ts
var MAX_BODY_BYTES = 64 * 1024;
var NO_STORE = "no-store, no-cache, must-revalidate, private";
async function readBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = chunk;
    total += buffer.length;
    if (total > MAX_BODY_BYTES) {
      req.destroy();
      return void 0;
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}
function parseFields(req, body) {
  const contentType = req.headers["content-type"] ?? "";
  if (contentType.includes("application/json")) {
    try {
      const parsed = JSON.parse(body);
      const fields2 = {};
      for (const [key, value] of Object.entries(parsed)) {
        if (typeof value === "string") fields2[key] = value;
      }
      return fields2;
    } catch {
      return {};
    }
  }
  const fields = {};
  for (const [key, value] of new URLSearchParams(body)) fields[key] = value;
  return fields;
}
function wantsJson(req) {
  const contentType = req.headers["content-type"] ?? "";
  if (contentType.includes("application/json")) return true;
  const accept = req.headers.accept ?? "";
  return accept.includes("application/json") && !accept.includes("text/html");
}
function sendHtml(res, status, html, extraHeaders = {}) {
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": NO_STORE,
    "referrer-policy": "same-origin",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    ...extraHeaders
  });
  res.end(html);
}
function sendJson(res, status, value, extraHeaders = {}) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": NO_STORE,
    "x-content-type-options": "nosniff",
    ...extraHeaders
  });
  res.end(JSON.stringify(value));
}
function sendRedirect(res, location, extraHeaders = {}) {
  res.writeHead(303, { location, "cache-control": NO_STORE, ...extraHeaders });
  res.end();
}
function sessionCookie(options) {
  const parts = [
    `${options.name}=${encodeURIComponent(options.value)}`,
    "Path=/",
    "HttpOnly",
    // Strict rather than Lax: every relay form is same-origin, and a Lax
    // cookie would ride along on a top-level navigation another site initiated.
    "SameSite=Strict",
    `Max-Age=${String(options.maxAgeSeconds)}`
  ];
  if (options.secure) parts.push("Secure");
  return parts.join("; ");
}
function safeNextPath(value) {
  if (value === null || !value.startsWith("/")) return "/";
  if (value.startsWith("//") || value.startsWith("/\\")) return "/";
  return value;
}

// src/proxy/scoped-settings.ts
var MAX_REQUEST_BYTES = 256 * 1024;
var MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
var MUTATE_ARGS = /* @__PURE__ */ new Set(["ns", "ops", "expectedRevision"]);
function isPlainObject(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
function mediaType(value) {
  return value?.split(";", 1)[0]?.trim().toLowerCase();
}
function plainEncoding(value) {
  if (value === void 0) return true;
  return typeof value === "string" && value.trim().toLowerCase() === "identity";
}
function refuseScoped(res, message) {
  sendJson(res, 403, { error: "forbidden", message });
}
async function readBounded(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = chunk;
    total += buffer.length;
    if (total > MAX_REQUEST_BYTES) return void 0;
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}
function refused(message) {
  return { ok: false, message };
}
function rebuildScopedRequest(method, parsed) {
  if (!isPlainObject(parsed)) return refused("the request is not a client-request envelope");
  if (parsed.type !== "client-request" || typeof parsed.rpcId !== "string") {
    return refused("the request is not a client-request envelope");
  }
  if (parsed.method !== method) return refused("the envelope names a different method than the path");
  const payload = parsed.payload;
  if (!isPlainObject(payload) || Object.keys(payload).length !== 1 || !isPlainObject(payload.args)) {
    return refused("the payload must hold exactly one args object");
  }
  const args = payload.args;
  const envelope = (rebuiltArgs) => ({
    ok: true,
    body: { type: "client-request", rpcId: parsed.rpcId, method, payload: { args: rebuiltArgs } }
  });
  if (method === "settings/describe") {
    if (Object.keys(args).length !== 0) return refused("settings/describe takes no arguments here");
    return envelope({});
  }
  if (Object.keys(args).some((key) => !MUTATE_ARGS.has(key))) {
    return refused("settings/mutate carries an argument this relay does not check");
  }
  if (args.ns !== REMOTE_SETTINGS_NAMESPACE) {
    return refused(`only the ${REMOTE_SETTINGS_NAMESPACE} settings namespace is served to this device`);
  }
  if (!Array.isArray(args.ops)) return refused("settings/mutate needs an ops array");
  const expected = args.expectedRevision;
  if (Object.hasOwn(args, "expectedRevision") && expected !== null && typeof expected !== "number") {
    return refused("expectedRevision must be a number");
  }
  return envelope({
    ns: REMOTE_SETTINGS_NAMESPACE,
    ops: args.ops,
    ...Object.hasOwn(args, "expectedRevision") && { expectedRevision: expected }
  });
}
function filterDescribeAnswer(parsed) {
  if (!isPlainObject(parsed) || parsed.type !== "server-response") return void 0;
  const result = parsed.result;
  if (!isPlainObject(result)) return void 0;
  if (result.ok === false) return parsed;
  if (result.ok !== true) return void 0;
  const value = result.value;
  if (!isPlainObject(value) || !Array.isArray(value.namespaces)) return void 0;
  const namespaces = value.namespaces.filter((entry) => isPlainObject(entry) && entry.ns === REMOTE_SETTINGS_NAMESPACE);
  return { ...parsed, result: { ...result, value: { ...value, namespaces } } };
}
async function exchange(req, target, body) {
  const authority = loopbackAuthority(target);
  const cookie = await target.session?.cookieFor(authority);
  const headers = upstreamHeaders(req.headers, authority, { cookie });
  delete headers["content-length"];
  delete headers["content-encoding"];
  delete headers["accept-encoding"];
  delete headers.expect;
  headers["content-type"] = "application/json";
  headers["content-length"] = String(body.length);
  return new Promise((resolve2) => {
    const upstream = httpRequest2({
      host: target.host,
      port: target.port,
      method: "POST",
      path: req.url ?? "/",
      headers,
      agent: false
    });
    upstream.setTimeout(target.timeoutMs, () => {
      upstream.destroy(new Error("dsh-relay: upstream timed out"));
    });
    upstream.on("error", () => {
      resolve2(void 0);
    });
    upstream.on("response", (response) => {
      const chunks = [];
      let total = 0;
      response.on("data", (chunk) => {
        total += chunk.length;
        if (total > MAX_RESPONSE_BYTES) {
          response.destroy();
          upstream.destroy();
          resolve2(void 0);
          return;
        }
        chunks.push(chunk);
      });
      response.on("error", () => {
        resolve2(void 0);
      });
      response.on("end", () => {
        resolve2({ status: response.statusCode ?? 502, headers: response.headers, body: Buffer.concat(chunks) });
      });
    });
    upstream.end(body);
  });
}
function sendBytes(res, status, contentType, body) {
  res.writeHead(status, {
    "content-type": contentType,
    "content-length": String(body.length),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  });
  res.end(body);
}
async function serveScopedSettings(req, res, method, target, log) {
  if (req.method !== "POST") {
    refuseScoped(res, "this method is served only to the machine running the harness");
    return;
  }
  if (mediaType(req.headers["content-type"]) !== "application/json" || !plainEncoding(req.headers["content-encoding"])) {
    sendJson(res, 415, { error: "unsupported-media-type", message: "send an uncompressed application/json body" });
    return;
  }
  const raw = await readBounded(req);
  if (raw === void 0) {
    sendJson(res, 413, { error: "too-large", message: "Request too large." });
    return;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw.toString("utf8"));
  } catch {
    sendJson(res, 400, { error: "bad-request", message: "body is not JSON" });
    return;
  }
  const rebuilt = rebuildScopedRequest(method, parsed);
  if (!rebuilt.ok) {
    log(`refused ${method}: ${rebuilt.message}`);
    refuseScoped(res, rebuilt.message);
    return;
  }
  const answer = await exchange(req, target, Buffer.from(JSON.stringify(rebuilt.body), "utf8"));
  if (answer === void 0) {
    if (!res.headersSent) sendJson(res, 502, { error: "bad-gateway", message: "upstream unavailable" });
    return;
  }
  const contentType = typeof answer.headers["content-type"] === "string" ? answer.headers["content-type"] : "application/octet-stream";
  if (method === "settings/mutate" || answer.status !== 200) {
    if (!plainEncoding(answer.headers["content-encoding"])) {
      sendJson(res, 502, { error: "bad-gateway", message: "the harness answered in an encoding the relay cannot check" });
      return;
    }
    sendBytes(res, answer.status, contentType, answer.body);
    return;
  }
  let filtered;
  if (mediaType(contentType) === "application/json" && plainEncoding(answer.headers["content-encoding"])) {
    try {
      filtered = filterDescribeAnswer(JSON.parse(answer.body.toString("utf8")));
    } catch {
      filtered = void 0;
    }
  }
  if (filtered === void 0) {
    log(`refused ${method}: the harness answered a shape the relay cannot filter`);
    sendJson(res, 502, { error: "bad-gateway", message: "the harness answered a shape the relay cannot filter" });
    return;
  }
  sendBytes(res, 200, "application/json; charset=utf-8", Buffer.from(JSON.stringify(filtered), "utf8"));
}

// src/proxy/ws.ts
import { request as httpRequest3 } from "node:http";
var SocketLedger = class {
  /** socket → the device id or `password` that opened it; undefined for the operator at the machine. */
  #sockets = /* @__PURE__ */ new Map();
  /**
   * Register a socket and forget it again when it closes.
   * @param socket - the upgraded socket.
   * @param owner - the device id, `password` for a sign-in, or undefined for loopback.
   */
  track(socket, owner) {
    this.#sockets.set(socket, owner);
    socket.once("close", () => {
      this.#sockets.delete(socket);
    });
  }
  /** Destroy every tracked socket. */
  destroyAll() {
    for (const socket of this.#sockets.keys()) socket.destroy();
    this.#sockets.clear();
  }
  /**
   * Destroy the sockets a revocation took away.
   * @param owner - one owner to close; undefined closes every socket a remote
   * credential opened, and leaves the operator's own loopback sockets alone.
   */
  destroyOwned(owner) {
    for (const [socket, opener] of this.#sockets) {
      if (opener === void 0) continue;
      if (owner !== void 0 && opener !== owner) continue;
      socket.destroy();
      this.#sockets.delete(socket);
    }
  }
  /** How many sockets are live. */
  get size() {
    return this.#sockets.size;
  }
};
function rejectUpgrade(socket, status, reason) {
  socket.end(`HTTP/1.1 ${String(status)} ${reason}\r
Connection: close\r
\r
`);
}
function tune(socket) {
  const tunable = socket;
  tunable.setNoDelay?.(true);
  tunable.setTimeout?.(0);
  tunable.setKeepAlive?.(true, 3e4);
}
function forwardUpgrade(req, socket, head, target, ledger, owner) {
  const early = () => {
    socket.destroy();
  };
  socket.on("error", early);
  startUpgrade(req, socket, head, target, ledger, early, owner).catch(() => {
    if (!socket.destroyed) rejectUpgrade(socket, 502, "Bad Gateway");
  });
}
async function startUpgrade(req, socket, head, target, ledger, early, owner) {
  const authority = loopbackAuthority(target);
  const cookie = await target.session?.cookieFor(authority);
  if (socket.destroyed) return;
  const upstream = httpRequest3({
    host: target.host,
    port: target.port,
    method: req.method ?? "GET",
    path: req.url ?? "/",
    // The upgrade needs the session as much as a POST does: 0.1.2 authenticates
    // `/api/remote.mux` before the handshake, and a refusal there surfaces to a
    // client as a stream that would not open rather than as a 401 it can read.
    headers: upstreamHeaders(req.headers, authority, { keepUpgrade: true, cookie }),
    agent: false
  });
  const abandon = () => {
    upstream.destroy();
    if (!socket.destroyed) socket.destroy();
  };
  socket.once("close", () => {
    upstream.destroy();
  });
  socket.on("error", abandon);
  socket.removeListener("error", early);
  upstream.on("error", () => {
    if (!socket.destroyed) rejectUpgrade(socket, 502, "Bad Gateway");
    upstream.destroy();
  });
  upstream.on("response", (response) => {
    const status = response.statusCode ?? 502;
    rejectUpgrade(socket, status, response.statusMessage ?? "Upgrade Failed");
    response.destroy();
  });
  upstream.on("upgrade", (response, upstreamSocket, upstreamHead) => {
    const lines = [`HTTP/1.1 ${String(response.statusCode ?? 101)} ${response.statusMessage ?? "Switching Protocols"}`];
    for (const [name2, value] of Object.entries(response.headers)) {
      if (value === void 0) continue;
      for (const single of Array.isArray(value) ? value : [value]) lines.push(`${name2}: ${single}`);
    }
    socket.write(`${lines.join("\r\n")}\r
\r
`);
    tune(socket);
    tune(upstreamSocket);
    ledger.track(socket, owner);
    ledger.track(upstreamSocket, owner);
    upstreamSocket.on("error", abandon);
    socket.removeListener("error", abandon);
    socket.on("error", () => {
      upstreamSocket.destroy();
    });
    upstreamSocket.on("close", () => {
      socket.destroy();
    });
    socket.on("close", () => {
      upstreamSocket.destroy();
    });
    if (upstreamHead.length > 0) socket.write(upstreamHead);
    if (head.length > 0) upstreamSocket.write(head);
    upstreamSocket.pipe(socket);
    socket.pipe(upstreamSocket);
  });
  upstream.end();
}

// src/routes.ts
import QRCode from "qrcode";

// src/peers.ts
import { randomBytes as randomBytes5, timingSafeEqual as timingSafeEqual3 } from "node:crypto";
import { request as httpsRequest } from "node:https";
import { hostname as hostname2 } from "node:os";

// src/tls.ts
import { X509Certificate, createHash as createHash2, createPublicKey } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join as join2 } from "node:path";
var SECRET_MODE = 384;
var CERT_FILE = "relay-cert.pem";
var KEY_FILE = "relay-key.pem";
var VALIDITY_DAYS = 825;
var SAN_DNS = 2;
var SAN_IP = 7;
function spkiFingerprint(certPem) {
  const spki = new X509Certificate(certPem).publicKey.export({ type: "spki", format: "der" });
  return createHash2("sha256").update(spki).digest("base64");
}
function certificateSans(publicHostnames) {
  return [.../* @__PURE__ */ new Set(["localhost", "127.0.0.1", ...localAddresses(), ...publicHostnames])];
}
async function generate(dir, sans, existingKey) {
  const { default: selfsigned } = await import("selfsigned");
  const notBefore = /* @__PURE__ */ new Date();
  const notAfter = new Date(notBefore.getTime() + VALIDITY_DAYS * 864e5);
  const options = {
    keyType: "ec",
    curve: "P-256",
    algorithm: "sha256",
    notBeforeDate: notBefore,
    notAfterDate: notAfter,
    extensions: [
      { name: "basicConstraints", cA: false, critical: true },
      { name: "keyUsage", digitalSignature: true, keyEncipherment: true, critical: true },
      { name: "extKeyUsage", serverAuth: true },
      {
        name: "subjectAltName",
        altNames: sans.map((value) => /^\d{1,3}(\.\d{1,3}){3}$/.test(value) ? { type: SAN_IP, ip: value } : { type: SAN_DNS, value })
      }
    ]
  };
  if (existingKey !== void 0) {
    const publicKey = createPublicKey(existingKey);
    options.keyPair = {
      privateKey: existingKey,
      publicKey: publicKey.export({ type: "spki", format: "pem" })
    };
  }
  const pems = await selfsigned.generate([{ name: "commonName", value: "dsh-relay" }], options);
  await mkdir(dir, { recursive: true, mode: 448 });
  await writeFile(join2(dir, CERT_FILE), pems.cert, { mode: SECRET_MODE });
  await writeFile(join2(dir, KEY_FILE), pems.private, { mode: SECRET_MODE });
  return {
    cert: pems.cert,
    key: pems.private,
    record: {
      fingerprint: spkiFingerprint(pems.cert),
      sans: [...sans],
      generatedAt: notBefore.getTime(),
      expiresAt: notAfter.getTime()
    }
  };
}
async function loadCertificate(options) {
  if (options.mode === "off") return void 0;
  if (options.mode === "files") {
    const [cert, key] = await Promise.all([
      readFile(options.certPath, "utf8"),
      readFile(options.keyPath, "utf8")
    ]);
    const parsed = new X509Certificate(cert);
    return {
      cert,
      key,
      record: {
        fingerprint: spkiFingerprint(cert),
        sans: [...options.sans],
        generatedAt: Date.parse(parsed.validFrom),
        expiresAt: Date.parse(parsed.validTo)
      }
    };
  }
  const wanted = [...options.sans].toSorted().join(",");
  const covered = options.existing !== void 0 && [...options.existing.sans].toSorted().join(",") === wanted;
  if (options.existing !== void 0 && covered && Date.now() < options.existing.expiresAt) {
    try {
      const [cert, key] = await Promise.all([
        readFile(join2(options.dir, CERT_FILE), "utf8"),
        readFile(join2(options.dir, KEY_FILE), "utf8")
      ]);
      await chmod(join2(options.dir, KEY_FILE), SECRET_MODE).catch(() => void 0);
      return { cert, key, record: options.existing };
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  let existingKey;
  try {
    existingKey = await readFile(join2(options.dir, KEY_FILE), "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return generate(options.dir, options.sans, existingKey);
}

// src/peers.ts
var FINGERPRINT_BYTES = 32;
var NONCE_BYTES2 = 24;
var OPEN_NONCE_TTL_MS = 6e4;
var MAX_RESPONSE_BYTES2 = 64 * 1024;
function peerName() {
  const name2 = hostname2().trim();
  return name2 === "" ? "PC" : name2.slice(0, 64);
}
function isFingerprint(value) {
  if (!/^[A-Za-z0-9+/]{43}=$/.test(value)) return false;
  return Buffer.from(value, "base64").length === FINGERPRINT_BYTES;
}
function normalizePeerOrigin(raw) {
  const trimmed = raw.trim();
  if (trimmed === "") return void 0;
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return void 0;
  }
  if (url.protocol !== "https:") return void 0;
  if (url.username !== "" || url.password !== "") return void 0;
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "") return void 0;
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "") return void 0;
  if (isLoopbackHostname(host)) return void 0;
  if (host === "0.0.0.0" || host === "::") return void 0;
  if (host.startsWith("169.254.")) return void 0;
  if (host.startsWith("fe80:")) return void 0;
  return url.origin;
}
function sameString(left, right) {
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  return a.length === b.length && timingSafeEqual3(a, b);
}
function peerRequest(options) {
  const url = new URL(options.path, `${options.origin}/`);
  const body = options.json === void 0 ? void 0 : JSON.stringify(options.json);
  return new Promise((resolve2, reject) => {
    const request = httpsRequest({
      host: url.hostname.replace(/^\[|\]$/g, ""),
      port: url.port === "" ? 443 : Number(url.port),
      path: `${url.pathname}${url.search}`,
      method: options.method,
      // Verified below against the pin. Without this switch a self-signed
      // relay could never be called at all.
      rejectUnauthorized: false,
      minVersion: "TLSv1.2",
      headers: {
        accept: "application/json",
        connection: "close",
        ...options.token === void 0 ? {} : { authorization: `Bearer ${options.token}` },
        ...body === void 0 ? {} : { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) }
      }
    }, (response) => {
      let fingerprint;
      try {
        const certificate = response.socket.getPeerCertificate();
        fingerprint = certificate.raw === void 0 ? void 0 : spkiFingerprint(certificate.raw);
      } catch {
        fingerprint = void 0;
      }
      if (options.pin !== void 0 && (fingerprint === void 0 || !sameString(fingerprint, options.pin))) {
        response.destroy();
        reject(new Error("pin-mismatch"));
        return;
      }
      const chunks = [];
      let total = 0;
      response.on("data", (chunk) => {
        total += chunk.length;
        if (total > MAX_RESPONSE_BYTES2) {
          request.destroy(new Error("response-too-large"));
          return;
        }
        chunks.push(chunk);
      });
      response.on("end", () => {
        resolve2({
          status: response.statusCode ?? 0,
          body: Buffer.concat(chunks).toString("utf8"),
          ...fingerprint === void 0 ? {} : { fingerprint }
        });
      });
    });
    request.setTimeout(options.timeoutMs, () => {
      request.destroy(new Error("timeout"));
    });
    request.on("error", reject);
    if (body !== void 0) request.write(body);
    request.end();
  });
}
var OpenNonceStore = class {
  #entries = /* @__PURE__ */ new Map();
  /**
   * Mint a nonce for one peer.
   * @param peerId - the linked computer opening this relay.
   * @param now - current epoch millis.
   * @param ttlMs - how long it stays claimable.
   * @returns the opaque nonce.
   */
  issue(peerId, now, ttlMs = OPEN_NONCE_TTL_MS) {
    for (const [nonce2, entry] of this.#entries) {
      if (now >= entry.expiresAt) this.#entries.delete(nonce2);
    }
    const nonce = randomBytes5(NONCE_BYTES2).toString("base64url");
    this.#entries.set(nonce, { peerId, expiresAt: now + ttlMs });
    return nonce;
  }
  /**
   * Claim a nonce, once.
   * @param nonce - the value from the handoff URL.
   * @param now - current epoch millis.
   * @returns the peer it was minted for, or undefined when unknown or expired.
   */
  consume(nonce, now) {
    const entry = this.#entries.get(nonce);
    if (entry === void 0) return void 0;
    this.#entries.delete(nonce);
    return now >= entry.expiresAt ? void 0 : entry.peerId;
  }
};

// src/computers.ts
var openNonces = new OpenNonceStore();
function parseObject(body) {
  try {
    const parsed = JSON.parse(body);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed : void 0;
  } catch {
    return void 0;
  }
}
function answerMessage(response) {
  const message = parseObject(response.body)?.message;
  return typeof message === "string" && message !== "" ? message : void 0;
}
function callFailure(error) {
  const message = error instanceof Error ? error.message : String(error);
  if (message === "pin-mismatch") return "The other PC presented a different certificate than the pin expected. Check the pin, or start the link again.";
  if (message === "timeout") return "The other PC did not answer in time.";
  if (message === "response-too-large") return "The other PC answered with more data than a link call should carry.";
  return `Could not reach the other PC: ${message}`;
}
async function acceptLink(context, fields) {
  if (!context.config.peersEnabled) {
    return { status: 404, body: { error: "peers-disabled", message: "Linking computers is turned off on this relay." } };
  }
  if (context.fingerprint === void 0) {
    return { status: 409, body: { error: "tls-required", message: "This relay is serving plaintext, so a link cannot be pinned." } };
  }
  if (!context.origin.startsWith("https://") || isLoopbackOrigin(context.origin)) {
    return {
      status: 409,
      body: { error: "unreachable", message: "This relay was reached on loopback. Link it through its network address instead." }
    };
  }
  const url = normalizePeerOrigin(fields.url ?? "");
  if (url === void 0) {
    return { status: 400, body: { error: "bad-url", message: "The other PC must offer an https address on the network." } };
  }
  const fingerprint = (fields.fingerprint ?? "").trim();
  if (!isFingerprint(fingerprint)) {
    return { status: 400, body: { error: "bad-fingerprint", message: "The other PC did not offer a usable certificate pin." } };
  }
  const callbackToken = (fields.callbackToken ?? "").trim();
  if (callbackToken.length < 20) {
    return { status: 400, body: { error: "bad-token", message: "The other PC did not offer a usable link token." } };
  }
  const paired = await context.auth.pairComputer({
    code: fields.code ?? "",
    name: (fields.name ?? "").trim() || "PC",
    url,
    fingerprint,
    callbackToken,
    address: context.address
  }, context.now);
  if (paired === "locked-out") {
    return { status: 429, body: { error: "rate-limited", message: "Too many attempts from this computer. Try again later." } };
  }
  if (paired === void 0) {
    return { status: 403, body: { error: "pairing-failed", message: "That code is not valid, has expired, or was already used." } };
  }
  return {
    status: 200,
    body: {
      linkId: paired.peer.linkId,
      name: peerName(),
      url: context.origin,
      fingerprint: context.fingerprint,
      token: paired.token
    }
  };
}
async function connectToPeer(context, input) {
  if (!context.config.peersEnabled) {
    return { ok: false, error: "Linking computers is turned off in this relay's settings." };
  }
  if (context.fingerprint === void 0) {
    return { ok: false, error: "This relay is serving plaintext. Linking needs TLS on both sides." };
  }
  const peerUrl = normalizePeerOrigin(input.url);
  if (peerUrl === void 0) {
    return { ok: false, error: "Enter the other PC's relay address as https://<address>:<port>." };
  }
  const selfUrl = normalizePeerOrigin(input.selfUrl);
  if (selfUrl === void 0) {
    return { ok: false, error: "This PC has no reachable https address to offer the other one." };
  }
  if (peerUrl === selfUrl) {
    return { ok: false, error: "That is this PC's own address." };
  }
  const pin = (input.pin ?? "").trim();
  if (pin !== "" && !isFingerprint(pin)) {
    return { ok: false, error: "A certificate pin is 44 base64 characters, copied from the other PC's pairing page." };
  }
  const callbackToken = mintToken();
  let response;
  try {
    response = await peerRequest({
      origin: peerUrl,
      method: "POST",
      path: "/relay/link",
      json: {
        code: input.code.trim(),
        name: peerName(),
        url: selfUrl,
        fingerprint: context.fingerprint,
        callbackToken
      },
      pin: pin === "" ? void 0 : pin,
      timeoutMs: context.config.peerTimeoutMs
    });
  } catch (error) {
    return { ok: false, error: callFailure(error) };
  }
  if (response.status !== 200) {
    return { ok: false, error: answerMessage(response) ?? `The other PC refused the link (HTTP ${String(response.status)}).` };
  }
  const parsed = parseObject(response.body);
  if (parsed === void 0) {
    return { ok: false, error: "The other PC answered something this relay does not understand." };
  }
  const token = typeof parsed.token === "string" ? parsed.token : "";
  const linkId = typeof parsed.linkId === "string" ? parsed.linkId : "";
  if (token === "" || linkId === "") {
    return { ok: false, error: "The other PC did not hand back a link token." };
  }
  const observed = response.fingerprint;
  if (observed === void 0) {
    return { ok: false, error: "The other PC did not present a certificate this relay can pin." };
  }
  const reportedPin = typeof parsed.fingerprint === "string" ? parsed.fingerprint : "";
  if (reportedPin !== "" && reportedPin !== observed) {
    return { ok: false, error: "The other PC reported a different certificate than the one it presented." };
  }
  const answerUrl = typeof parsed.url === "string" ? normalizePeerOrigin(parsed.url) : void 0;
  if (answerUrl === void 0) {
    return { ok: false, error: "The other PC answered without an address this relay can reach it at." };
  }
  const name2 = typeof parsed.name === "string" && parsed.name.trim() !== "" ? parsed.name.trim() : "PC";
  const peer = await context.auth.recordPeer({
    name: name2,
    url: answerUrl,
    fingerprint: observed,
    linkId,
    inboundToken: callbackToken,
    outboundToken: token,
    address: context.address
  }, context.now);
  return { ok: true, peer };
}
async function listPeers(context) {
  if (!context.config.peersEnabled) return [];
  return Promise.all(context.auth.peers.map(async (peer) => {
    try {
      const response = await peerRequest({
        origin: peer.url,
        method: "GET",
        path: "/relay/peer/status",
        token: peer.outboundToken,
        pin: peer.fingerprint,
        timeoutMs: context.config.peerTimeoutMs
      });
      const online = response.status === 200;
      if (online) await context.auth.touchPeer(peer.id, void 0, context.now);
      return { peer, online };
    } catch {
      return { peer, online: false };
    }
  }));
}
async function requestOpen(context, peerId) {
  if (!context.config.peersEnabled) {
    return { error: "Linking computers is turned off in this relay's settings." };
  }
  const peer = context.auth.peers.find((entry) => entry.id === peerId);
  if (peer === void 0) {
    return { error: "That computer is not linked any more." };
  }
  let response;
  try {
    response = await peerRequest({
      origin: peer.url,
      method: "POST",
      path: "/relay/peer/open",
      token: peer.outboundToken,
      pin: peer.fingerprint,
      timeoutMs: context.config.peerTimeoutMs
    });
  } catch (error) {
    return { error: callFailure(error) };
  }
  if (response.status !== 200) {
    return { error: answerMessage(response) ?? `The other PC refused to open (HTTP ${String(response.status)}).` };
  }
  const reportedValue = parseObject(response.body)?.url;
  const reported = typeof reportedValue === "string" ? reportedValue : "";
  const target = enterTarget(reported, peer.url);
  if (target === void 0) {
    return { error: "The other PC answered with a handoff address this relay does not trust." };
  }
  await context.auth.touchPeer(peer.id, void 0, context.now);
  return { url: target };
}
function enterTarget(raw, peerOrigin) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return void 0;
  }
  if (url.origin !== peerOrigin) return void 0;
  if (url.pathname !== "/relay/peer/enter") return void 0;
  const nonce = url.searchParams.get("nonce");
  if (nonce === null || nonce === "") return void 0;
  return url.toString();
}

// src/pages/theme.ts
var THEME_CSS = `
:root {
  --dsw-font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC',
    'Hiragino Sans GB', 'Microsoft YaHei', 'Helvetica Neue', Helvetica, Arial, sans-serif;
  --ds-font-family-code: 'SF Mono', 'JetBrains Mono', 'Fira Code', Consolas,
    'Liberation Mono', Menlo, Courier, 'PingFang SC', 'Microsoft YaHei';
  --ds-ease-in-out: cubic-bezier(0.4, 0, 0.2, 1);
  --ds-transition-duration: 0.2s;
  /* Shadows are the one family upstream does not flip between themes. */
  --dsw-shadow-lv1: 0 2px 4px 0 rgba(0, 0, 0, 0.05);
  --dsw-shadow-lv3:
    0 0 1px 0 rgba(0, 0, 0, 0.2), 0 0 4px 0 rgba(0, 0, 0, 0.02), 0 12px 32px 0 rgba(0, 0, 0, 0.08);
}

body {
  --dsw-alias-bg-base: rgb(255, 255, 255);
  --dsw-alias-bg-layer-1: rgb(255, 255, 255);
  --dsw-alias-bg-layer-2: rgb(255, 255, 255);
  --dsw-alias-bg-layer-3: rgb(255, 255, 255);
  --dsw-alias-bg-module-platform: rgb(245, 246, 247);
  --dsw-alias-border-l1: rgba(0, 0, 0, 0.04);
  --dsw-alias-border-l2: rgba(0, 0, 0, 0.1);
  --dsw-alias-border-l3: rgba(0, 0, 0, 0.12);
  --dsw-alias-brand-primary: rgb(15, 17, 21);
  --dsw-alias-button-primary-fill: rgb(15, 17, 21);
  --dsw-alias-button-primary-hover: rgb(67, 69, 74);
  --dsw-alias-interactive-bg-hover: rgba(38, 49, 72, 0.06);
  --dsw-alias-interactive-bg-active: rgba(38, 49, 72, 0.1);
  --dsw-alias-label-primary: rgb(15, 17, 21);
  --dsw-alias-label-secondary: rgb(97, 102, 107);
  --dsw-alias-label-tertiary: rgb(129, 133, 140);
  --dsw-alias-label-caption: rgb(173, 178, 184);
  --dsw-alias-label-dimmed: rgb(225, 229, 238);
  --dsw-alias-label-primary-foreground: rgb(255, 255, 255);
  --dsw-alias-scrollbar-bg-l2: rgb(229, 229, 229);
  --dsw-alias-scrollbar-hover-l2: rgb(212, 212, 212);
  --dsw-alias-state-business-primary: rgb(65, 118, 230);
  --dsw-alias-state-error-primary: rgb(236, 19, 19);
  --dsw-alias-state-success-primary: rgb(34, 197, 94);
  --dsw-alias-state-warn-primary: rgb(245, 158, 11);
  --dsw-alias-state-warn-tertiary: rgb(254, 245, 231);
  --dsw-alias-state-warn-label: rgb(221, 134, 41);
  --dsw-static-neutral-bluish-400: rgb(173, 178, 184);
  --dsw-specific-login-input: rgb(249, 250, 251);
  --dsw-specific-tip: rgb(245, 246, 247);
  /* Upstream has no state-error-tertiary alias, so an error notice was
     borrowing the amber warn surface. These are its red-100 and red-900 steps. */
  --dsw-specific-error-tip: rgb(254, 226, 226);
  --dsw-qr-ink: rgb(15, 17, 21);
  --dsw-qr-paper: rgb(255, 255, 255);
}

body[data-ds-dark-theme] {
  --dsw-alias-bg-base: rgb(21, 21, 23);
  --dsw-alias-bg-layer-1: rgb(35, 35, 36);
  --dsw-alias-bg-layer-2: rgb(44, 44, 46);
  --dsw-alias-bg-layer-3: rgb(53, 54, 56);
  --dsw-alias-bg-module-platform: rgb(53, 54, 56);
  --dsw-alias-border-l1: rgba(255, 255, 255, 0.06);
  --dsw-alias-border-l2: rgba(255, 255, 255, 0.12);
  --dsw-alias-border-l3: rgba(255, 255, 255, 0.16);
  --dsw-alias-brand-primary: rgb(249, 250, 251);
  --dsw-alias-button-primary-fill: rgb(249, 250, 251);
  --dsw-alias-button-primary-hover: rgb(235, 238, 242);
  --dsw-alias-interactive-bg-hover: rgba(255, 255, 255, 0.08);
  --dsw-alias-interactive-bg-active: rgba(255, 255, 255, 0.14);
  --dsw-alias-label-primary: rgb(249, 250, 251);
  --dsw-alias-label-secondary: rgb(207, 211, 214);
  --dsw-alias-label-tertiary: rgb(173, 178, 184);
  --dsw-alias-label-caption: rgb(129, 133, 140);
  --dsw-alias-label-dimmed: rgb(67, 69, 74);
  --dsw-alias-label-primary-foreground: rgb(15, 17, 21);
  --dsw-alias-scrollbar-bg-l2: rgb(84, 85, 87);
  --dsw-alias-scrollbar-hover-l2: rgb(101, 103, 107);
  --dsw-alias-state-business-primary: rgb(103, 158, 254);
  --dsw-alias-state-error-primary: rgb(242, 90, 90);
  --dsw-alias-state-warn-tertiary: rgb(39, 36, 31);
  --dsw-specific-login-input: rgb(27, 27, 28);
  --dsw-specific-tip: rgb(53, 54, 56);
  --dsw-specific-error-tip: rgb(87, 12, 12);
  --dsw-qr-ink: rgb(15, 17, 21);
  --dsw-qr-paper: rgb(249, 250, 251);
}

html { height: 100%; }
body { min-height: 100%; margin: 0; }

body {
  font-family: var(--dsw-font-family);
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-base);
  display: flex;
  justify-content: center;
  padding: 24px;
  box-sizing: border-box;
}

button, input, select, textarea { font-family: inherit; }

/* Scrollbar skin, ported from the harness sheet so a scrolling relay page does
   not render a light native bar over the dark palette. The @supports gate is
   load-bearing rather than defensive: a non-auto scrollbar-color makes
   Chromium and Safari drop every ::-webkit-scrollbar rule, so declaring both
   paths silences the hover state on exactly the engines that implement it. */
@supports not selector(::-webkit-scrollbar) {
  body, body * {
    scrollbar-width: thin;
    scrollbar-color: var(--dsw-alias-scrollbar-bg-l2) transparent;
  }
}
@supports selector(::-webkit-scrollbar) {
  ::-webkit-scrollbar { width: 8px; height: 8px; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb { border-radius: 4px; background: var(--dsw-alias-scrollbar-bg-l2); }
  ::-webkit-scrollbar-thumb:hover { background: var(--dsw-alias-scrollbar-hover-l2); }
}

/* Centred by auto margins rather than align-items: a flex item centred on the
   cross axis is clipped past the top of the viewport once it grows taller than
   one, and the device list does. Auto margins centre while there is room and
   yield to the scroll when there is not. */
.card {
  width: min(380px, 100%);
  margin: auto 0;
  box-sizing: border-box;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 24px;
  background: var(--dsw-alias-bg-layer-2);
  box-shadow: var(--dsw-shadow-lv3);
  padding: 24px;
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.card.wide { width: min(560px, 100%); }

.brand { display: flex; align-items: center; gap: 8px; color: var(--dsw-alias-brand-primary); }
.brand svg { display: block; }
.brand .wordmark { font-size: 16px; line-height: 24px; font-weight: 600; letter-spacing: 0.08em; }

h1 { margin: 0; font-size: 20px; line-height: 28px; font-weight: 500; }
h2 { margin: 0; font-size: 16px; line-height: 24px; font-weight: 500; }
p { margin: 0; font-size: 14px; line-height: 22px; color: var(--dsw-alias-label-secondary); }
.caption { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
code, .mono { font-family: var(--ds-font-family-code); font-size: 13px; line-height: 20px; }

form { display: flex; flex-direction: column; gap: 12px; }
label { font-size: 13px; line-height: 20px; font-weight: 500; }

input[type="text"], input[type="password"], input[type="url"] {
  height: 36px;
  box-sizing: border-box;
  width: 100%;
  padding: 0 12px;
  border-radius: 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-specific-login-input);
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
  line-height: 22px;
  outline: none;
  transition: border-color var(--ds-transition-duration) var(--ds-ease-in-out);
}
select {
  height: 36px;
  box-sizing: border-box;
  width: 100%;
  padding: 0 12px;
  border-radius: 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-specific-login-input);
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 14px;
  line-height: 22px;
  outline: none;
  transition: border-color var(--ds-transition-duration) var(--ds-ease-in-out);
}
input:focus-visible, select:focus-visible { border-color: var(--dsw-alias-state-business-primary); }

/* The capsule from the harness's Button primitive: h36, pad 0/14, gap 4, r18,
   with the compact form at h28/r14. The .btn class carries the same geometry
   onto an anchor, so a navigation target is a control rather than a line of
   underlined text: every action on these pages ends up with one weight and one
   hit target whether it posts a form or follows a link. */
button, .btn {
  height: 36px;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 0 14px;
  border: none;
  border-radius: 18px;
  cursor: pointer;
  font-size: 14px;
  line-height: 22px;
  font-weight: 400;
  color: var(--dsw-alias-label-primary);
  background: transparent;
  text-decoration: none;
  transition: background var(--ds-transition-duration) var(--ds-ease-in-out),
    color var(--ds-transition-duration) var(--ds-ease-in-out);
}
button:disabled { cursor: not-allowed; opacity: 0.4; }
button.primary, .btn.primary {
  background: var(--dsw-alias-button-primary-fill);
  color: var(--dsw-alias-label-primary-foreground);
}
button.primary:hover:not(:disabled), .btn.primary:hover {
  background: var(--dsw-alias-button-primary-hover);
}
button.outline, .btn.outline { border: 1px solid var(--dsw-alias-border-l2); }
button.outline:hover:not(:disabled), .btn.outline:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
button.ghost, .btn.ghost { color: var(--dsw-alias-label-secondary); }
button.ghost:hover:not(:disabled), .btn.ghost:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
button.ghost:active:not(:disabled), .btn.ghost:active {
  background: var(--dsw-alias-interactive-bg-active);
}
button.sm, .btn.sm { height: 28px; padding: 0 10px; border-radius: 14px; font-size: 12px; line-height: 18px; }
button:focus-visible, .btn:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}

/* One row of equal-weight actions. A form is a column everywhere else on these
   pages, which would otherwise put every single-button form on a line of its
   own; inside an action row it is only the wrapper its button needs to post,
   so display: contents lets the button itself be the flex item. */
.actions { display: flex; flex-wrap: wrap; align-items: stretch; gap: 8px; }
.actions form { display: contents; }
.actions > .btn, .actions > button, .actions form > button { flex: 1 1 auto; }
.actions.stack { flex-direction: column; }
.actions.stack > .btn, .actions.stack > button, .actions.stack form > button { flex: none; }

/* The pairing page's address picker. It is one decision rather than a form to
   fill in, so it stays a row; the label takes the full width above it. */
form.origins { flex-direction: row; flex-wrap: wrap; align-items: center; gap: 8px; }
form.origins label { flex: 1 1 100%; }
form.origins select {
  flex: 1 1 200px;
  height: 36px;
  box-sizing: border-box;
  padding: 0 12px;
  border-radius: 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-specific-login-input);
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
  line-height: 22px;
  font-family: var(--ds-font-family-code);
}
form.origins button { flex: none; }

/* A link inside running prose keeps the accent treatment. A link wearing .btn
   is a control, and a control never underlines. */
a { color: var(--dsw-alias-state-business-primary); text-decoration: none; }
a:hover, a:focus-visible { text-decoration: underline; }
a.btn:hover, a.btn:focus-visible { text-decoration: none; }

.notice {
  border-radius: 12px;
  padding: 10px 12px;
  font-size: 13px;
  line-height: 20px;
}
.notice.error { background: var(--dsw-specific-error-tip); color: var(--dsw-alias-state-error-primary); }
.notice.warn { background: var(--dsw-alias-state-warn-tertiary); color: var(--dsw-alias-state-warn-label); }
.notice.tip { background: var(--dsw-specific-tip); color: var(--dsw-alias-label-secondary); }

.rows { display: flex; flex-direction: column; gap: 8px; }
.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l1);
}
.row .meta { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.row .name { font-size: 14px; line-height: 22px; font-weight: 500; }
.row .sub { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.row form { display: contents; }
.row .end { display: flex; align-items: center; gap: 10px; flex: none; }

/* The StateDot halo: a full-size layer at a tenth opacity behind a solid core
   inset to 60%, both riding the colour its state sets on the element. */
.dot {
  position: relative;
  display: inline-block;
  width: 10px;
  height: 10px;
  flex: none;
}
.dot::before, .dot::after { content: ''; position: absolute; border-radius: 50%; background: currentColor; }
.dot::before { inset: 0; opacity: 0.1; }
.dot::after { inset: 20%; }
.dot.ok { color: var(--dsw-alias-state-success-primary); }
.dot.off { color: var(--dsw-alias-label-caption); }

.qr { display: flex; justify-content: center; padding: 16px; border-radius: 12px; background: var(--dsw-qr-paper); }
.qr svg { width: 100%; height: auto; max-width: 260px; shape-rendering: crispEdges; }

.code {
  text-align: center;
  font-family: var(--ds-font-family-code);
  font-size: 24px;
  line-height: 32px;
  letter-spacing: 0.24em;
  font-weight: 600;
}

.fingerprint { word-break: break-all; color: var(--dsw-alias-label-tertiary); }

@media (prefers-reduced-motion: reduce) {
  * { transition: none !important; animation: none !important; }
}
`;
var THEME_BOOT_JS = `
try {
  var dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
  document.body.toggleAttribute('data-ds-dark-theme', dark);
} catch (error) { /* a browser without matchMedia simply stays light */ }
`;

// src/pages/layout.ts
function escapeHtml(value) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
var MARK = `<svg width="22" height="22" viewBox="0 0 22 22" fill="none" aria-hidden="true">
  <circle cx="11" cy="11" r="2.4" fill="currentColor"/>
  <path d="M6.6 6.6a6.2 6.2 0 0 0 0 8.8M15.4 6.6a6.2 6.2 0 0 1 0 8.8"
        stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
  <path d="M3.6 3.6a10.4 10.4 0 0 0 0 14.8M18.4 3.6a10.4 10.4 0 0 1 0 14.8"
        stroke="currentColor" stroke-width="1.6" stroke-linecap="round" opacity="0.4"/>
</svg>`;
function page(options) {
  const refresh = options.refresh === void 0 ? "" : `<meta http-equiv="refresh" content="0; url=${escapeHtml(options.refresh)}">`;
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<meta name="color-scheme" content="light dark">
${refresh}
<title>${escapeHtml(options.title)}</title>
<style>${THEME_CSS}</style>
</head>
<body>
<script>${THEME_BOOT_JS}</script>
<main class="card${options.wide === true ? " wide" : ""}">
  <div class="brand">${MARK}<span class="wordmark">DSH RELAY</span></div>
  ${options.body}
</main>
</body>
</html>
`;
}

// src/pages/views.ts
var DEVICE_ID_SUFFIX = 4;
function shortId(id) {
  return id.slice(-DEVICE_ID_SUFFIX);
}
function since(timestamp, now) {
  if (timestamp === void 0) return "never";
  const seconds = Math.max(0, Math.round((now - timestamp) / 1e3));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${String(minutes)} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${String(hours)} h ago`;
  return `${String(Math.round(hours / 24))} d ago`;
}
function loginPage(options) {
  const notice = options.error === void 0 ? "" : `<div class="notice error">${escapeHtml(options.error)}</div>`;
  return page({
    title: "\u0412\u0445\u043E\u0434 \u0432 DSH Desktop",
    body: `
  <h1>\u0412\u0445\u043E\u0434 \u0432 DSH Desktop</h1>
  <p>\u0412\u0432\u0435\u0434\u0438\u0442\u0435 \u043F\u0430\u0440\u043E\u043B\u044C, \u0441\u043E\u0445\u0440\u0430\u043D\u0451\u043D\u043D\u044B\u0439 \u0432 \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0430\u0445 DSH Desktop \u043D\u0430 \u043A\u043E\u043C\u043F\u044C\u044E\u0442\u0435\u0440\u0435.</p>
  ${notice}
  <form method="post" action="/relay/login">
    <input type="hidden" name="next" value="${escapeHtml(options.next)}">
    <label for="password">\u041F\u0430\u0440\u043E\u043B\u044C</label>
    <input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
    <button class="primary" type="submit">\u0412\u043E\u0439\u0442\u0438</button>
  </form>`
  });
}
function passwordPage(options) {
  const notice = options.error === void 0 ? "" : `<div class="notice error">${escapeHtml(options.error)}</div>`;
  const heading = options.hasPassword ? "Change the password" : "Set a password";
  const lead = options.hasPassword ? 'Replacing it does not sign anyone out. Use <a href="/relay/devices">sign out everywhere</a> on the devices page for that.' : "Nobody can sign in from the network until you set one. Anyone who does can run commands on this machine, because that is what the agent does.";
  return page({
    title: heading,
    body: `
  <h1>${escapeHtml(heading)}</h1>
  <p>${lead}</p>
  ${notice}
  <form method="post" action="/relay/password">
    <input type="hidden" name="next" value="${escapeHtml(options.next)}">
    <label for="password">${options.hasPassword ? "New password" : "Password"}</label>
    <input id="password" name="password" type="password" autocomplete="new-password" required minlength="10" autofocus>
    <label for="confirm">Confirm</label>
    <input id="confirm" name="confirm" type="password" autocomplete="new-password" required minlength="10">
    <button class="primary" type="submit">${options.hasPassword ? "Replace password" : "Set password"}</button>
  </form>
  <p class="caption">At least 10 characters. Only reachable from the machine running the harness${options.hasPassword ? ", or with an existing session" : ""}.</p>
  <div class="actions">
    <a class="btn outline" href="/relay/devices">Связанные устройства</a>
  </div>
  <div class="actions">
    <a class="btn ghost" href="/">Вернуться в DSH</a>
  </div>`
  });
}
function pairPage(options) {
  const plain = options.plainUrl === void 0 ? "" : `<div class="notice tip">DSH Mobile 0.5.0 cannot use TLS, so it connects over the plain listener instead:
       <br><span class="mono">${escapeHtml(options.plainUrl)}</span></div>`;
  const pin = options.fingerprint === void 0 ? `<div class="notice warn">This relay is serving plaintext. Anything on the network path can read the traffic.</div>` : `<p class="caption fingerprint">Certificate pin (SHA-256/SPKI)<br><span class="mono">${escapeHtml(options.fingerprint)}</span></p>`;
  const picker = options.origins === void 0 ? "" : `<form method="get" action="/relay/pair" class="origins">
    <label for="origin">Address your device can reach</label>
    <select id="origin" name="origin">
      ${options.origins.map((entry) => `<option value="${escapeHtml(entry.origin)}"${entry.origin === options.url ? " selected" : ""}>${escapeHtml(entry.label)}</option>`).join("\n      ")}
    </select>
    <button class="outline" type="submit">Show this address</button>
  </form>
  <p class="caption">Labels name the adapter and its numeric IP. <strong>Tailscale</strong> is shown only for
     addresses verified to be Tailscale's own.</p>`;
  const noNetwork = options.loopbackOnly !== true ? "" : `<div class="notice warn">No network address was found, so this QR points at loopback and no other
       device can reach it. Connect this machine to the network your device is on, then reload this page \u2014 or
       open the relay's address on the device and type the code by hand.</div>`;
  return page({
    wide: true,
    title: "Pair a device",
    body: `
  <h1>Pair a device</h1>
  <p>Scan this with the DSH Mobile app, or open <span class="mono">${escapeHtml(options.url)}/relay/pair</span> on the device and type the code.</p>
  <div class="qr">${options.qrSvg}</div>
  ${picker}
  ${noNetwork}
  <div class="code">${escapeHtml(options.code)}</div>
  <p class="caption">Expires in ${String(options.expiresInSeconds)} seconds, and works once.</p>
  ${plain}
  ${pin}
  <div class="actions">
    <form method="post" action="/relay/pair/new">
      <button class="outline" type="submit">New code</button>
    </form>
    <a class="btn outline" href="/relay/devices">Связанные устройства</a>
    <a class="btn outline" href="/relay/computers">Computers</a>
  </div>
  <div class="actions">
    <a class="btn ghost" href="/">Вернуться в DSH</a>
  </div>`
  });
}
function claimPage(options) {
  const notice = options.error === void 0 ? "" : `<div class="notice error">${escapeHtml(options.error)}</div>`;
  return page({
    title: "\u041F\u0440\u0438\u0432\u044F\u0437\u043A\u0430 \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u0430",
    body: `
  <h1>\u041F\u0440\u0438\u0432\u044F\u0437\u043A\u0430 \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u0430</h1>
  <p>\u0412\u0432\u0435\u0434\u0438\u0442\u0435 \u043E\u0434\u043D\u043E\u0440\u0430\u0437\u043E\u0432\u044B\u0439 \u043A\u043E\u0434 \u0438\u0437 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043A DSH Desktop \u043D\u0430 \u043A\u043E\u043C\u043F\u044C\u044E\u0442\u0435\u0440\u0435.</p>
  ${notice}
  <form method="post" action="/relay/pair">
    <label for="code">\u041A\u043E\u0434 \u043F\u0440\u0438\u0432\u044F\u0437\u043A\u0438</label>
    <input id="code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code"
           required value="${escapeHtml(options.code ?? "")}" ${options.code === void 0 ? "autofocus" : ""}>
    <label for="name">\u041D\u0430\u0437\u0432\u0430\u043D\u0438\u0435 \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u0430</label>
    <input id="name" name="name" type="text" required maxlength="64" placeholder="Pixel 8"
           ${options.code === void 0 ? "" : "autofocus"}>
    <button class="primary" type="submit">\u041F\u0440\u0438\u0432\u044F\u0437\u0430\u0442\u044C</button>
  </form>`
  });
}
function pairedPage(options) {
  const grant = options.granted ? `<div class="notice tip">This device's network address is now accepted for a limited time, so DSH Mobile 0.5.0 \u2014
       which cannot send a credential of its own \u2014 can connect. It is not a substitute for the token: it stops working
       when the address changes, and it never reaches the harness settings or credentials.</div>` : "";
  const plain = options.plainUrl === void 0 ? "" : `<p class="caption">In DSH Mobile, connect to <span class="mono">${escapeHtml(options.plainUrl)}</span>.</p>`;
  return page({
    wide: true,
    title: "Device paired",
    body: `
  <h1>Paired</h1>
  <p><strong>${escapeHtml(options.deviceName)}</strong> is enrolled. Its token is shown once and never again \u2014 a client
     that supports it sends this as <span class="mono">Authorization: Bearer &lt;token&gt;</span>.</p>
  <div class="notice tip mono" style="word-break: break-all">${escapeHtml(options.token)}</div>
  ${grant}
  ${plain}
  <div class="actions">
    <a class="btn primary" href="/">Open the harness</a>
    <a class="btn outline" href="/relay/devices">Связанные устройства</a>
  </div>`
  });
}
function devicesPage(options) {
  const rows = options.devices.length === 0 ? '<p class="caption">Nothing paired yet.</p>' : options.devices.map((device) => `
    <div class="row">
      <div class="meta">
        <span class="name">${escapeHtml(device.name)} <span class="mono">${escapeHtml(shortId(device.id))}</span></span>
        <span class="sub">paired ${escapeHtml(since(device.createdAt, options.now))} &middot; last seen ${escapeHtml(since(device.lastSeenAt, options.now))}${device.lastAddress === void 0 ? "" : ` &middot; ${escapeHtml(device.lastAddress)}`}</span>
      </div>
      <div class="end">
        <span class="dot ${device.lastSeenAt === void 0 ? "off" : "ok"}"></span>
        <form method="post" action="/relay/devices/revoke">
          <input type="hidden" name="deviceId" value="${escapeHtml(device.id)}">
          <button class="outline sm" type="submit">Revoke</button>
        </form>
      </div>
    </div>`).join("");
  const pin = options.fingerprint === void 0 ? "" : `<p class="caption fingerprint">Pin <span class="mono">${escapeHtml(options.fingerprint)}</span></p>`;
  const plain = options.plainUrl === void 0 ? "" : `<div class="row"><div class="meta"><span class="name">Plain listener</span>
       <span class="sub">${escapeHtml(options.plainUrl)} &middot; compatibility clients only</span></div>
       <span class="dot ok"></span></div>`;
  return page({
    wide: true,
    title: "Paired devices",
    body: `
  <h1>Paired devices</h1>
  <div class="rows">
    <div class="row">
      <div class="meta">
        <span class="name">Relay</span>
        <span class="sub">${escapeHtml(options.url)} &middot; TLS ${escapeHtml(options.tlsMode)}</span>
      </div>
      <span class="dot ok"></span>
    </div>
    ${plain}
  </div>
  ${pin}
  <div class="rows">${rows}</div>
  <div class="row">
    <div class="meta">
      <span class="name">Password sign-in</span>
      <span class="sub">${options.hasPassword ? "set" : "not set \u2014 nobody can sign in from the network"}</span>
    </div>
    <span class="dot ${options.hasPassword ? "ok" : "off"}"></span>
  </div>
  <div class="actions">
    <form method="post" action="/relay/pair/new">
      <button class="primary" type="submit">Pair a new device</button>
    </form>
    <a class="btn outline" href="/relay/computers">Computers</a>
  </div>
  <div class="actions">
    <a class="btn outline" href="/relay/password">${options.hasPassword ? "Change the password" : "Set a password"}</a>
    <form method="post" action="/relay/signout-everywhere">
      <button class="outline" type="submit">Sign out everywhere</button>
    </form>
  </div>
  <p class="caption">Signing out everywhere rotates the signing key: every paired device and every browser session stops working at once.</p>
  <div class="actions">
    <a class="btn ghost" href="/">Вернуться в DSH</a>
  </div>`
  });
}
function computersPage(options) {
  const notices = [
    options.error === void 0 ? "" : `<div class="notice error">${escapeHtml(options.error)}</div>`,
    options.linked === true ? '<div class="notice tip">Linked. The other computer records this one too, so both lists show the pair.</div>' : "",
    options.unlinked === true ? '<div class="notice tip">Unlinked. The other computer sees the link stop working on its next call.</div>' : "",
    options.navigable ? "" : `<div class="notice warn">Open a linked computer from a browser at this PC's own relay address, not from the harness window: the window cannot load another computer's self-signed certificate, and a failed navigation there takes the app down. Linking itself works here.</div>`,
    options.enabled && options.fingerprint !== void 0 && options.origins.length === 0 ? '<div class="notice warn">No network address was found, so this PC has no handoff address to offer the other computer. Connect this PC to the network the other computer is on, then reload this page.</div>' : "",
    options.enabled ? "" : `<div class="notice warn">Linking computers is turned off in this relay's settings. Turn on <strong>Link with other computers</strong> under Plugins \u2192 dsh-relay \u2192 Configure.</div>`
  ].join("\n  ");
  const addresses = options.origins.length === 0 ? '<span class="sub">No network address was found.</span>' : options.origins.map((entry) => `<span class="sub mono">${escapeHtml(entry.origin)}</span> <span class="sub">${escapeHtml(entry.label)}</span>`).join("<br>");
  const pin = options.fingerprint === void 0 ? '<div class="notice warn">This relay is serving plaintext. Linking another PC needs TLS on both sides, so it cannot start here.</div>' : `<p class="caption fingerprint">Certificate pin (SHA-256/SPKI)<br><span class="mono">${escapeHtml(options.fingerprint)}</span></p>`;
  const originOptions = options.origins.map((entry) => `<option value="${escapeHtml(entry.origin)}">${escapeHtml(entry.label)}</option>`).join("\n        ");
  const connectForm = options.enabled && options.origins.length > 0 && options.fingerprint !== void 0 ? `<h2>Connect to another PC</h2>
  <p>On the other PC, open its <strong>Pair a device</strong> page. It shows the code and pin this form asks for.</p>
  <form method="post" action="/relay/computers/connect">
    <label for="selfUrl">This PC's address the other PC will use</label>
    <select id="selfUrl" name="selfUrl" autocomplete="off">
        ${originOptions}
    </select>
    <label for="url">The other PC's relay address</label>
    <input id="url" name="url" type="url" inputmode="url" required placeholder="https://192.168.1.10:3443">
    <label for="code">\u041A\u043E\u0434 \u043F\u0440\u0438\u0432\u044F\u0437\u043A\u0438</label>
    <input id="code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" required>
    <label for="pin">Certificate pin (optional)</label>
    <input id="pin" name="pin" type="text" autocomplete="off" placeholder="The other PC's pairing page shows it">
    <button class="primary" type="submit">Connect</button>
  </form>
  <p class="caption">The pin is optional but recommended: it proves the certificate before the code is spent. Without it, the first certificate seen is recorded and checked on every later call.</p>` : "";
  const linked = options.peers.length === 0 ? '<p class="caption">No computers linked yet.</p>' : options.peers.map(({ peer, online }) => `
    <div class="row">
      <div class="meta">
        <span class="name">${escapeHtml(peer.name)} <span class="mono">${escapeHtml(peer.linkId.slice(-4))}</span></span>
        <span class="sub mono">${escapeHtml(peer.url)}</span>
        <span class="sub">${online ? "reachable" : "not answering"} &middot; last seen ${escapeHtml(since(peer.lastSeenAt, options.now))}</span>
      </div>
      <div class="end">
        <span class="dot ${online ? "ok" : "off"}"></span>
        ${online && options.navigable ? `<form method="post" action="/relay/computers/open">
          <input type="hidden" name="peerId" value="${escapeHtml(peer.id)}">
          <button class="primary sm" type="submit">Open</button>
        </form>` : '<button class="primary sm" type="button" disabled>Open</button>'}
        <form method="post" action="/relay/computers/unlink">
          <input type="hidden" name="peerId" value="${escapeHtml(peer.id)}">
          <button class="outline sm" type="submit">Unlink</button>
        </form>
      </div>
    </div>`).join("");
  return page({
    wide: true,
    title: "Computers",
    body: `
  <h1>Computers</h1>
  <p>This PC shares its harness through this relay. Linking another PC lets this browser open that PC's harness in one click, and lets its operator open this one.</p>
  ${notices}
  <div class="rows">
    <div class="row">
      <div class="meta">
        <span class="name">${escapeHtml(options.name)}</span>
        <span class="sub">this computer &middot; TLS ${escapeHtml(options.tlsMode)}</span>
      </div>
      <span class="dot ok"></span>
    </div>
    <div class="row">
      <div class="meta">
        <span class="name">Reachable at</span>
        ${addresses}
      </div>
    </div>
    <div class="row">
      <div class="meta">
        <span class="name">Password sign-in</span>
        <span class="sub">${options.hasPassword ? "set" : "not set \u2014 nobody can sign in from the network"}</span>
      </div>
      <span class="dot ${options.hasPassword ? "ok" : "off"}"></span>
    </div>
    <div class="row">
      <div class="meta">
        <span class="name">Paired devices</span>
        <span class="sub">${String(options.deviceCount)} ${options.deviceCount === 1 ? "device" : "devices"}</span>
      </div>
      <a class="btn outline sm" href="/relay/devices">Manage</a>
    </div>
  </div>
  ${pin}
  ${connectForm}
  <h2>Linked computers</h2>
  <div class="rows">${linked}</div>
  <div class="actions">
    <a class="btn outline" href="/relay/pair">Pair a device</a>
    <a class="btn outline" href="/relay/password">${options.hasPassword ? "Change the password" : "Set a password"}</a>
  </div>
  <div class="actions">
    <a class="btn ghost" href="/">Вернуться в DSH</a>
  </div>
  <p class="caption">Opening a linked computer leaves this relay and shows its harness on its own address; the browser may warn once about its self-signed certificate. Unlinking on either computer ends the pair's calls.</p>`
  });
}
function handoffPage(peerName2) {
  return page({
    title: "Opening",
    refresh: "/",
    body: `
  <h1>Opening ${escapeHtml(peerName2)}</h1>
  <p>Signed in to the other computer's relay. If the page does not move on its own, use the button below.</p>
  <div class="actions">
    <a class="btn primary" href="/">Open the harness</a>
  </div>
  <p class="caption">This handoff link works once. Opening it again asks for a new one.</p>`
  });
}
function messagePage(options) {
  return page({
    title: options.title,
    body: `
  <h1>${escapeHtml(options.title)}</h1>
  <div class="notice ${options.kind ?? "tip"}">${escapeHtml(options.message)}</div>
  <div class="actions">
    <a class="btn outline" href="/">\u041D\u0430\u0437\u0430\u0434</a>
  </div>`
  });
}

// src/routes.ts
var RELAY_PREFIX = "/relay";
var MAX_NEXT_LENGTH = 2048;
function landingPath(requested) {
  if (requested === void 0 || requested.length > MAX_NEXT_LENGTH) return "/";
  if (!/^[\x21-\x7e]*$/.test(requested)) return "/";
  return safeNextPath(requested);
}
function isOperator(identity) {
  return identity.credential === "loopback" || identity.credential === "session";
}
function isAuthenticated(identity) {
  return identity.credential !== "none";
}
function computersContextOf(context) {
  return {
    auth: context.auth,
    config: context.config,
    origin: context.origin,
    fingerprint: context.fingerprint,
    address: context.address,
    now: context.now
  };
}
async function renderComputers(context, extra) {
  const peers = await listPeers(computersContextOf(context));
  const origins = pairingOriginOptions(context.origin, context.pairingAddresses()).filter((entry) => !isLoopbackOrigin(entry.origin));
  return computersPage({
    name: peerName(),
    now: context.now,
    origins,
    fingerprint: context.fingerprint,
    tlsMode: context.config.tls,
    hasPassword: context.auth.hasPassword,
    deviceCount: context.auth.devices.length,
    peers,
    enabled: context.config.peersEnabled,
    navigable: context.secure,
    ...extra
  });
}
function refuse(req, res, message) {
  if (wantsJson(req)) {
    sendJson(res, 403, { error: "forbidden", message });
    return;
  }
  sendHtml(res, 403, messagePage({ title: "\u0414\u043E\u0441\u0442\u0443\u043F \u0437\u0430\u043F\u0440\u0435\u0449\u0451\u043D", message, kind: "error" }));
}
async function renderQr(context, code, selected, options) {
  const urls = options.map((entry) => entry.origin);
  const payload = pairingPayload({
    url: selected,
    urls: urls.length > 1 ? urls : void 0,
    plainUrl: context.plainOrigin,
    fingerprint: context.fingerprint,
    code
  });
  return QRCode.toString(JSON.stringify(payload), {
    type: "svg",
    margin: 0,
    errorCorrectionLevel: "M",
    color: { dark: "#0f1115", light: "#ffffff" }
  });
}
async function handleRelayRoute(req, res, url, context) {
  const { auth, config, identity, now } = context;
  const path = url.pathname;
  const method = req.method ?? "GET";
  if (path === "/relay/health" && (method === "GET" || method === "HEAD")) {
    sendJson(res, 200, { service: "dsh-relay", ok: true });
    return;
  }
  if (path === "/relay/login" && method === "GET") {
    if (!auth.hasPassword && isOperator(identity)) {
      sendRedirect(res, "/relay/password");
      return;
    }
    if (isAuthenticated(identity)) {
      sendRedirect(res, safeNextPath(url.searchParams.get("next")));
      return;
    }
    if (!auth.hasPassword) {
      refuse(req, res, "\u041F\u0430\u0440\u043E\u043B\u044C \u0435\u0449\u0451 \u043D\u0435 \u0437\u0430\u0434\u0430\u043D. \u0421\u043D\u0430\u0447\u0430\u043B\u0430 \u0441\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u0435 \u043F\u0430\u0440\u043E\u043B\u044C \u0432 \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0430\u0445 DSH Desktop \u043D\u0430 \u043A\u043E\u043C\u043F\u044C\u044E\u0442\u0435\u0440\u0435.");
      return;
    }
    sendHtml(res, 200, loginPage({ next: safeNextPath(url.searchParams.get("next")) }));
    return;
  }
  if (path === "/relay/password" && method === "GET") {
    if (auth.hasPassword ? !isOperator(identity) : identity.credential !== "loopback") {
      refuse(req, res, "Set the password from the machine running the harness.");
      return;
    }
    sendHtml(res, 200, passwordPage({
      hasPassword: auth.hasPassword,
      next: safeNextPath(url.searchParams.get("next"))
    }));
    return;
  }
  if (path === "/relay/password" && method === "POST") {
    if (auth.hasPassword ? !isOperator(identity) : identity.credential !== "loopback") {
      refuse(req, res, "Set the password from the machine running the harness.");
      return;
    }
    const body = await readBody(req);
    if (body === void 0) {
      refuse(req, res, "\u0421\u043B\u0438\u0448\u043A\u043E\u043C \u0431\u043E\u043B\u044C\u0448\u043E\u0439 \u0437\u0430\u043F\u0440\u043E\u0441.");
      return;
    }
    const fields = parseFields(req, body);
    const password = fields.password ?? "";
    const next = safeNextPath(fields.next ?? "/relay/devices");
    const reject = (message) => {
      sendHtml(res, 400, passwordPage({ hasPassword: auth.hasPassword, error: message, next }));
    };
    if (password.length < 10) {
      reject("Use at least 10 characters.");
      return;
    }
    if (fields.confirm !== void 0 && fields.confirm !== password) {
      reject("The two passwords do not match.");
      return;
    }
    await auth.setPassword(password);
    if (wantsJson(req)) {
      sendJson(res, 200, { ok: true });
      return;
    }
    sendRedirect(res, next);
    return;
  }
  if (path === "/relay/login" && method === "POST") {
    const body = await readBody(req);
    if (body === void 0) {
      refuse(req, res, "\u0421\u043B\u0438\u0448\u043A\u043E\u043C \u0431\u043E\u043B\u044C\u0448\u043E\u0439 \u0437\u0430\u043F\u0440\u043E\u0441.");
      return;
    }
    const fields = parseFields(req, body);
    const next = safeNextPath(fields.next ?? "/");
    const outcome = await auth.signIn(fields.password ?? "", context.address, now);
    if (outcome === "no-password") {
      refuse(req, res, "\u041F\u0430\u0440\u043E\u043B\u044C \u0435\u0449\u0451 \u043D\u0435 \u0437\u0430\u0434\u0430\u043D \u0432 \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0430\u0445 DSH Desktop.");
      return;
    }
    if (outcome === "locked-out") {
      sendHtml(res, 429, loginPage({ error: "\u0421\u043B\u0438\u0448\u043A\u043E\u043C \u043C\u043D\u043E\u0433\u043E \u043F\u043E\u043F\u044B\u0442\u043E\u043A. \u041F\u043E\u043F\u0440\u043E\u0431\u0443\u0439\u0442\u0435 \u043F\u043E\u0437\u0436\u0435.", next }), {
        "retry-after": String(Math.ceil(config.lockoutMs / 1e3))
      });
      return;
    }
    if (outcome === "bad-password") {
      sendHtml(res, 403, loginPage({ error: "\u041D\u0435\u0432\u0435\u0440\u043D\u044B\u0439 \u043F\u0430\u0440\u043E\u043B\u044C.", next }));
      return;
    }
    const cookie = sessionCookie({
      name: SESSION_COOKIE,
      value: outcome.cookie,
      maxAgeSeconds: Math.floor(config.sessionTtlMs / 1e3),
      secure: context.secure
    });
    if (wantsJson(req)) {
      sendJson(res, 200, { expiresAt: outcome.expiresAt }, { "set-cookie": cookie });
      return;
    }
    sendRedirect(res, next, { "set-cookie": cookie });
    return;
  }
  if (path === "/relay/logout" && method === "POST") {
    const cookie = sessionCookie({ name: SESSION_COOKIE, value: "", maxAgeSeconds: 0, secure: context.secure });
    sendRedirect(res, "/relay/login", { "set-cookie": cookie });
    return;
  }
  if (path === "/relay/pair/new" && method === "POST") {
    if (!isOperator(identity)) {
      refuse(req, res, "Pairing codes are issued from the machine running the harness.");
      return;
    }
    auth.pairing.issue(config.pairingCodeLength, config.pairingWindowMs, now);
    sendRedirect(res, "/relay/pair");
    return;
  }
  if (path === "/relay/pair" && method === "GET") {
    if (isOperator(identity)) {
      const code = auth.pairing.peek(now) ?? auth.pairing.issue(config.pairingCodeLength, config.pairingWindowMs, now);
      const options = pairingOriginOptions(context.origin, context.pairingAddresses());
      const requested = url.searchParams.get("origin");
      const selected = requested !== null && options.some((option) => option.origin === requested) ? requested : options[0]?.origin ?? context.origin;
      sendHtml(res, 200, pairPage({
        qrSvg: await renderQr(context, code, selected, options),
        code: code.code,
        expiresInSeconds: Math.max(0, Math.round((code.expiresAt - now) / 1e3)),
        url: selected,
        origins: options.length > 1 ? options : void 0,
        loopbackOnly: isLoopbackOrigin(selected),
        plainUrl: context.plainOrigin,
        fingerprint: context.fingerprint
      }));
      return;
    }
    const supplied = url.searchParams.get("code");
    sendHtml(res, 200, claimPage({ code: supplied ?? void 0 }));
    return;
  }
  if (path === "/relay/pair" && method === "POST") {
    const body = await readBody(req);
    if (body === void 0) {
      refuse(req, res, "\u0421\u043B\u0438\u0448\u043A\u043E\u043C \u0431\u043E\u043B\u044C\u0448\u043E\u0439 \u0437\u0430\u043F\u0440\u043E\u0441.");
      return;
    }
    const fields = parseFields(req, body);
    const paired = await auth.pair({
      code: fields.code ?? "",
      name: fields.name ?? fields.deviceName ?? "device",
      address: context.address
    }, now);
    if (paired === "locked-out") {
      const until = auth.lockedUntil(context.address, now) ?? now + config.lockoutMs;
      const retryAfter = String(Math.max(1, Math.ceil((until - now) / 1e3)));
      if (wantsJson(req)) {
        sendJson(res, 429, { error: "rate-limited", message: "\u0421\u043B\u0438\u0448\u043A\u043E\u043C \u043C\u043D\u043E\u0433\u043E \u043F\u043E\u043F\u044B\u0442\u043E\u043A. \u041F\u043E\u043F\u0440\u043E\u0431\u0443\u0439\u0442\u0435 \u043F\u043E\u0437\u0436\u0435." }, {
          "retry-after": retryAfter
        });
        return;
      }
      sendHtml(res, 429, claimPage({ error: "\u0421\u043B\u0438\u0448\u043A\u043E\u043C \u043C\u043D\u043E\u0433\u043E \u043F\u043E\u043F\u044B\u0442\u043E\u043A \u0441 \u044D\u0442\u043E\u0433\u043E \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u0430. \u041F\u043E\u043F\u0440\u043E\u0431\u0443\u0439\u0442\u0435 \u043F\u043E\u0437\u0436\u0435." }), {
        "retry-after": retryAfter
      });
      return;
    }
    if (paired === void 0) {
      if (wantsJson(req)) {
        sendJson(res, 403, { error: "pairing-failed", message: "That code is not valid." });
        return;
      }
      sendHtml(res, 403, claimPage({ error: "\u041A\u043E\u0434 \u043D\u0435\u0432\u0435\u0440\u0435\u043D, \u0443\u0441\u0442\u0430\u0440\u0435\u043B \u0438\u043B\u0438 \u0443\u0436\u0435 \u0438\u0441\u043F\u043E\u043B\u044C\u0437\u043E\u0432\u0430\u043D." }));
      return;
    }
    const granted = context.config.compat.addressGrants && auth.identify({ headers: {}, address: context.address, local: false }, now).credential === "address-grant";
    if (wantsJson(req)) {
      sendJson(res, 200, {
        deviceId: paired.device.id,
        token: paired.token,
        expiresAt: paired.device.expiresAt,
        ...context.fingerprint !== void 0 && { fingerprint: context.fingerprint }
      });
      return;
    }
    const cookie = sessionCookie({
      name: SESSION_COOKIE,
      value: "",
      maxAgeSeconds: 0,
      secure: context.secure
    });
    sendHtml(res, 200, pairedPage({
      deviceName: paired.device.name,
      token: paired.token,
      granted,
      plainUrl: context.plainOrigin
    }), { "set-cookie": cookie });
    return;
  }
  if (path === "/relay/devices" && method === "GET") {
    if (!isOperator(identity)) {
      refuse(req, res, "Sign in to manage devices.");
      return;
    }
    sendHtml(res, 200, devicesPage({
      devices: auth.devices,
      now,
      tlsMode: config.tls,
      hasPassword: auth.hasPassword,
      fingerprint: context.fingerprint,
      url: context.origin,
      plainUrl: context.plainOrigin
    }));
    return;
  }
  if (path === "/relay/devices/revoke" && method === "POST") {
    if (!isOperator(identity)) {
      refuse(req, res, "Sign in to manage devices.");
      return;
    }
    const body = await readBody(req);
    if (body === void 0) {
      refuse(req, res, "\u0421\u043B\u0438\u0448\u043A\u043E\u043C \u0431\u043E\u043B\u044C\u0448\u043E\u0439 \u0437\u0430\u043F\u0440\u043E\u0441.");
      return;
    }
    const fields = parseFields(req, body);
    await auth.revoke(fields.deviceId ?? "", now);
    sendRedirect(res, "/relay/devices");
    return;
  }
  if (path === "/relay/signout-everywhere" && method === "POST") {
    if (!isOperator(identity)) {
      refuse(req, res, "Sign in to manage devices.");
      return;
    }
    await auth.signOutEverywhere();
    const cookie = sessionCookie({ name: SESSION_COOKIE, value: "", maxAgeSeconds: 0, secure: context.secure });
    sendRedirect(res, "/relay/login", { "set-cookie": cookie });
    return;
  }
  if (path === "/relay/session/open" && method === "POST") {
    if (identity.credential !== "device" || identity.deviceId === void 0) {
      sendJson(res, 403, { error: "forbidden", message: "present this device's bearer token to open a session" });
      return;
    }
    const body = await readBody(req);
    if (body === void 0) {
      sendJson(res, 413, { error: "too-large", message: "\u0421\u043B\u0438\u0448\u043A\u043E\u043C \u0431\u043E\u043B\u044C\u0448\u043E\u0439 \u0437\u0430\u043F\u0440\u043E\u0441." });
      return;
    }
    const opened = auth.openDeviceSession(identity.deviceId, landingPath(parseFields(req, body).next), now);
    if (opened === void 0) {
      sendJson(res, 403, { error: "forbidden", message: "this device is no longer paired" });
      return;
    }
    const enterPath = `/relay/session/enter?code=${encodeURIComponent(opened.code)}`;
    sendJson(res, 200, {
      code: opened.code,
      path: enterPath,
      url: `${context.origin}${enterPath}`,
      expiresAt: opened.expiresAt
    });
    return;
  }
  if (path === "/relay/session/enter" && method === "GET") {
    const entered = auth.enterDeviceSession(url.searchParams.get("code") ?? "", now);
    if (entered === void 0) {
      const message = "\u041E\u0434\u043D\u043E\u0440\u0430\u0437\u043E\u0432\u044B\u0439 \u043A\u043E\u0434 \u0432\u0445\u043E\u0434\u0430 \u0443\u0436\u0435 \u0438\u0441\u043F\u043E\u043B\u044C\u0437\u043E\u0432\u0430\u043D, \u0443\u0441\u0442\u0430\u0440\u0435\u043B \u0438\u043B\u0438 \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u043E \u043E\u0442\u043A\u043B\u044E\u0447\u0435\u043D\u043E. \u041E\u0442\u043A\u0440\u043E\u0439\u0442\u0435 \u0435\u0433\u043E \u0437\u0430\u043D\u043E\u0432\u043E \u0438\u0437 \u043F\u0440\u0438\u043B\u043E\u0436\u0435\u043D\u0438\u044F.";
      if (wantsJson(req)) {
        sendJson(res, 403, { error: "handoff-failed", message }, { "referrer-policy": "no-referrer" });
        return;
      }
      sendHtml(res, 403, messagePage({ title: "\u041A\u043E\u0434 \u0432\u0445\u043E\u0434\u0430 \u043D\u0435 \u043F\u0440\u0438\u043D\u044F\u0442", message, kind: "error" }), {
        "referrer-policy": "no-referrer"
      });
      return;
    }
    const cookie = sessionCookie({
      name: DEVICE_COOKIE,
      value: entered.cookie,
      maxAgeSeconds: Math.max(1, Math.floor((entered.expiresAt - now) / 1e3)),
      secure: context.secure
    });
    sendRedirect(res, entered.next, { "set-cookie": cookie, "referrer-policy": "no-referrer" });
    return;
  }
  if (path === "/relay/computers" && method === "GET") {
    if (!isOperator(identity)) {
      refuse(req, res, "Sign in to manage computers.");
      return;
    }
    sendHtml(res, 200, await renderComputers(context, {
      linked: url.searchParams.get("linked") === "1",
      unlinked: url.searchParams.get("unlinked") === "1"
    }));
    return;
  }
  if (path === "/relay/computers/connect" && method === "POST") {
    if (!isOperator(identity)) {
      refuse(req, res, "Sign in to link another computer.");
      return;
    }
    const body = await readBody(req);
    if (body === void 0) {
      refuse(req, res, "\u0421\u043B\u0438\u0448\u043A\u043E\u043C \u0431\u043E\u043B\u044C\u0448\u043E\u0439 \u0437\u0430\u043F\u0440\u043E\u0441.");
      return;
    }
    const fields = parseFields(req, body);
    const result = await connectToPeer(computersContextOf(context), {
      url: fields.url ?? "",
      code: fields.code ?? "",
      selfUrl: fields.selfUrl ?? "",
      pin: fields.pin
    });
    if (!result.ok) {
      sendHtml(res, 400, await renderComputers(context, { error: result.error }));
      return;
    }
    sendRedirect(res, "/relay/computers?linked=1");
    return;
  }
  if (path === "/relay/computers/open" && method === "POST") {
    if (!isOperator(identity)) {
      refuse(req, res, "Sign in to open another computer.");
      return;
    }
    if (!context.secure) {
      sendHtml(res, 400, await renderComputers(context, {
        error: "Open from a browser at this PC's relay address. The harness window cannot load another computer's self-signed certificate."
      }));
      return;
    }
    const body = await readBody(req);
    if (body === void 0) {
      refuse(req, res, "\u0421\u043B\u0438\u0448\u043A\u043E\u043C \u0431\u043E\u043B\u044C\u0448\u043E\u0439 \u0437\u0430\u043F\u0440\u043E\u0441.");
      return;
    }
    const fields = parseFields(req, body);
    const result = await requestOpen(computersContextOf(context), fields.peerId ?? "");
    if ("error" in result) {
      sendHtml(res, 400, await renderComputers(context, { error: result.error }));
      return;
    }
    sendRedirect(res, result.url);
    return;
  }
  if (path === "/relay/computers/unlink" && method === "POST") {
    if (!isOperator(identity)) {
      refuse(req, res, "Sign in to unlink a computer.");
      return;
    }
    const body = await readBody(req);
    if (body === void 0) {
      refuse(req, res, "\u0421\u043B\u0438\u0448\u043A\u043E\u043C \u0431\u043E\u043B\u044C\u0448\u043E\u0439 \u0437\u0430\u043F\u0440\u043E\u0441.");
      return;
    }
    const fields = parseFields(req, body);
    const removed = await auth.removePeer(fields.peerId ?? "");
    if (!removed) {
      sendHtml(res, 400, await renderComputers(context, { error: "That computer is not linked." }));
      return;
    }
    sendRedirect(res, "/relay/computers?unlinked=1");
    return;
  }
  if (path === "/relay/link" && method === "POST") {
    const body = await readBody(req);
    if (body === void 0) {
      sendJson(res, 413, { error: "too-large", message: "\u0421\u043B\u0438\u0448\u043A\u043E\u043C \u0431\u043E\u043B\u044C\u0448\u043E\u0439 \u0437\u0430\u043F\u0440\u043E\u0441." });
      return;
    }
    const answer = await acceptLink(computersContextOf(context), parseFields(req, body));
    sendJson(res, answer.status, answer.body);
    return;
  }
  if (path === "/relay/peer/status" && method === "GET") {
    if (!config.peersEnabled) {
      sendJson(res, 404, { error: "not-found" });
      return;
    }
    const peer = auth.identifyPeer(req.headers);
    if (peer === void 0) {
      sendJson(res, 403, { error: "forbidden", message: "link token not accepted" });
      return;
    }
    await auth.touchPeer(peer.id, context.address, now);
    sendJson(res, 200, { ok: true, service: "dsh-relay", name: peerName() });
    return;
  }
  if (path === "/relay/peer/open" && method === "POST") {
    if (!config.peersEnabled) {
      sendJson(res, 404, { error: "not-found" });
      return;
    }
    const peer = auth.identifyPeer(req.headers);
    if (peer === void 0) {
      sendJson(res, 403, { error: "forbidden", message: "link token not accepted" });
      return;
    }
    await auth.touchPeer(peer.id, context.address, now);
    const nonce = openNonces.issue(peer.id, now);
    sendJson(res, 200, { url: `${context.origin}/relay/peer/enter?nonce=${encodeURIComponent(nonce)}` });
    return;
  }
  if (path === "/relay/peer/enter" && method === "GET") {
    if (!config.peersEnabled) {
      sendJson(res, 404, { error: "not-found" });
      return;
    }
    const nonce = url.searchParams.get("nonce") ?? "";
    const peerId = openNonces.consume(nonce, now);
    const peer = peerId === void 0 ? void 0 : auth.peers.find((entry) => entry.id === peerId);
    if (peer === void 0) {
      sendHtml(res, 403, messagePage({
        title: "Link not accepted",
        message: "That handoff link was already used, has expired, or the link was removed. Open the computer again from the other PC.",
        kind: "error"
      }));
      return;
    }
    const grant = auth.sessionGrant(now);
    const cookie = sessionCookie({
      name: SESSION_COOKIE,
      value: grant.cookie,
      maxAgeSeconds: Math.floor(config.sessionTtlMs / 1e3),
      secure: context.secure
    });
    void auth.touchPeer(peer.id, context.address, now);
    sendHtml(res, 200, handoffPage(peer.name), { "set-cookie": cookie, "referrer-policy": "no-referrer" });
    return;
  }
  if (wantsJson(req)) {
    sendJson(res, 404, { error: "not-found" });
    return;
  }
  sendHtml(res, 404, messagePage({ title: "\u0421\u0442\u0440\u0430\u043D\u0438\u0446\u0430 \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D\u0430", message: "\u0422\u0430\u043A\u043E\u0433\u043E \u0430\u0434\u0440\u0435\u0441\u0430 \u0434\u043E\u0441\u0442\u0443\u043F\u0430 \u0441 \u0442\u0435\u043B\u0435\u0444\u043E\u043D\u0430 \u043D\u0435\u0442.", kind: "error" }));
}

// src/server.ts
var PRIMARY_POLICY = (secure) => ({
  secure,
  accepts: /* @__PURE__ */ new Set(["loopback", "session", "device", "device-session", "address-grant"]),
  servesRelayRoutes: true
});
var COMPAT_POLICY = {
  secure: false,
  accepts: /* @__PURE__ */ new Set(["loopback", "device", "address-grant"]),
  servesRelayRoutes: false
};
var WRITE_PREFIXES = ["/api/", "/api?"];
var WRITE_PATHS = /* @__PURE__ */ new Set(["/api"]);
function writeAllowed(pathname, extra) {
  if (WRITE_PATHS.has(pathname)) return true;
  if (WRITE_PREFIXES.some((prefix) => pathname.startsWith(prefix))) return true;
  return extra.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}
function wantsDocument(req) {
  const accept = req.headers.accept ?? "";
  return accept.includes("text/html");
}
function originOf(req, secure) {
  const host = typeof req.headers.host === "string" ? req.headers.host : "localhost";
  return `${secure ? "https" : "http"}://${host}`;
}
function plainOriginOf(req, plainPort) {
  if (plainPort === void 0) return void 0;
  const host = typeof req.headers.host === "string" ? req.headers.host : "localhost";
  const hostname3 = host.replace(/:\d+$/, "");
  return `http://${hostname3}:${String(plainPort)}`;
}
async function serve(req, res, runtime, policy, authorities) {
  const now = Date.now();
  const address = normalizeAddress(req.socket.remoteAddress);
  const local = runtime.requireCredentials !== true && isLoopbackHostname(address === "" ? "x" : address);
  if ((!local || isForwarded(req.headers)) && runtime.auth.exceedsRate(address, now)) {
    res.writeHead(429, { "content-type": "text/plain; charset=utf-8", "retry-after": "60" });
    res.end("too many requests");
    return;
  }
  const rejection = checkFence(
    { headers: req.headers, method: req.method, directLoopbackPeer: local && !isForwarded(req.headers) },
    authorities
  );
  if (rejection !== void 0) {
    const named = rejection === "untrusted-host" ? `${rejection} (Host: ${String(req.headers.host ?? "")}; add it to publicHostnames)` : rejection;
    runtime.log(`refused ${req.method ?? "GET"} ${req.url ?? "/"} from ${address}: ${named}`);
    res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
    res.end("forbidden");
    return;
  }
  let url;
  try {
    url = new URL(req.url ?? "/", "http://relay.invalid");
  } catch {
    res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
    res.end("bad request");
    return;
  }
  if (deniedPath(req.url, runtime)) {
    sendJson(res, 403, { error: "desktop-only", message: "\u042D\u0442\u0430 \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0430 \u0434\u043E\u0441\u0442\u0443\u043F\u043D\u0430 \u043D\u0430 \u043A\u043E\u043C\u043F\u044C\u044E\u0442\u0435\u0440\u0435 \u0441 DSH Desktop." });
    return;
  }
  const identity = classify(runtime.auth, req, address, local, policy, now);
  if (url.pathname === RELAY_PREFIX || url.pathname.startsWith(`${RELAY_PREFIX}/`)) {
    if (!policy.servesRelayRoutes && url.pathname !== "/relay/health") {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("not found");
      return;
    }
    await handleRelayRoute(req, res, url, {
      auth: runtime.auth,
      config: runtime.config,
      identity,
      address,
      origin: originOf(req, policy.secure),
      pairingAddresses: runtime.pairingAddresses ?? (() => []),
      plainOrigin: plainOriginOf(req, runtime.plainPort),
      fingerprint: runtime.fingerprint,
      secure: policy.secure,
      now
    });
    return;
  }
  const method = req.method ?? "GET";
  const isRead = method === "GET" || method === "HEAD" || method === "OPTIONS";
  if (!isRead && !writeAllowed(url.pathname, runtime.config.extraProxyPaths)) {
    runtime.log(`refused ${method} ${url.pathname}: not a proxied write path`);
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("not found");
    return;
  }
  if (!isAuthenticated(identity)) {
    if (wantsDocument(req) && policy.servesRelayRoutes) {
      sendRedirect(res, `/relay/login?next=${encodeURIComponent(url.pathname + url.search)}`);
      return;
    }
    if ((req.headers.accept ?? "").includes("application/json") || url.pathname.startsWith("/api")) {
      sendJson(res, 403, { error: "forbidden", message: "pair this device with the relay first" });
      return;
    }
    sendHtml(res, 403, messagePage({
      title: "\u0412\u0445\u043E\u0434 \u043D\u0435 \u0432\u044B\u043F\u043E\u043B\u043D\u0435\u043D",
      message: "\u0412\u043E\u0439\u0434\u0438\u0442\u0435 \u043F\u043E \u043F\u0430\u0440\u043E\u043B\u044E \u0438\u043B\u0438 \u043F\u0440\u0438\u0432\u044F\u0436\u0438\u0442\u0435 \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u043E, \u0447\u0442\u043E\u0431\u044B \u043E\u0442\u043A\u0440\u044B\u0442\u044C DSH Desktop.",
      kind: "error"
    }));
    return;
  }
  if (isPinnedMethod(url.pathname, identity.privileged)) {
    const scoped = scopedSettingsMethod(url.pathname);
    if (scoped !== void 0 && runtime.config.uiSyncSettings && reachesScopedSettings(identity)) {
      if (identity.deviceId !== void 0) {
        touchDevice(runtime, identity.deviceId, address, now);
      }
      await serveScopedSettings(req, res, scoped, runtime.target, runtime.log);
      return;
    }
    runtime.log(`refused ${url.pathname} for ${identity.credential}: privileged method`);
    sendJson(res, 403, {
      error: "forbidden",
      message: "this method is served only to the machine running the harness"
    });
    return;
  }
  if (identity.deviceId !== void 0) {
    touchDevice(runtime, identity.deviceId, address, now);
  }
  await forward(req, res, runtime.target);
}
function touchDevice(runtime, deviceId, address, now) {
  runtime.auth.touch(deviceId, address, now).catch((error) => {
    runtime.log(`could not record device ${deviceId} as seen: ${String(error)}`);
  });
}
function reachesScopedSettings(identity) {
  return identity.credential === "session" || identity.credential === "device" || identity.credential === "device-session";
}
function socketOwner(identity) {
  if (identity.credential === "loopback") return void 0;
  return identity.deviceId ?? "password";
}
function classify(auth, req, address, local, policy, now) {
  const identity = auth.identify({ headers: req.headers, address, local }, now);
  if (!policy.accepts.has(identity.credential)) return { credential: "none", privileged: false };
  return identity;
}
function serveUpgrade(req, socket, head, runtime, policy, authorities, ledger) {
  const now = Date.now();
  const address = normalizeAddress(req.socket.remoteAddress);
  const local = runtime.requireCredentials !== true && isLoopbackHostname(address === "" ? "x" : address);
  if (checkFence(
    { headers: req.headers, method: req.method, directLoopbackPeer: local && !isForwarded(req.headers) },
    authorities
  ) !== void 0) {
    rejectUpgrade(socket, 403, "Forbidden");
    return;
  }
  if (deniedPath(req.url, runtime)) {
    rejectUpgrade(socket, 403, "Forbidden");
    return;
  }
  const identity = classify(runtime.auth, req, address, local, policy, now);
  if (!isAuthenticated(identity)) {
    rejectUpgrade(socket, 403, "Forbidden");
    return;
  }
  if (identity.deviceId !== void 0) {
    touchDevice(runtime, identity.deviceId, address, now);
  }
  ledger.track(socket, socketOwner(identity));
  forwardUpgrade(req, socket, head, runtime.target, ledger, socketOwner(identity));
}
async function startListener(options) {
  const policy = options.compat === true ? COMPAT_POLICY : PRIMARY_POLICY(options.tls !== void 0);
  const ledger = new SocketLedger();
  const unsubscribe = options.runtime.auth.onRevoked((revocation) => {
    ledger.destroyOwned(revocation.kind === "device" ? revocation.deviceId : void 0);
  });
  const handler = (req, res) => {
    void serve(req, res, options.runtime, policy, options.authorities).catch((error) => {
      options.runtime.log(`request failed: ${String(error)}`);
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
        res.end("internal error");
      } else {
        res.destroy();
      }
    });
  };
  const server = options.tls === void 0 ? createHttpServer(handler) : createHttpsServer({ cert: options.tls.cert, key: options.tls.key, minVersion: "TLSv1.2" }, handler);
  server.on("upgrade", (req, socket, head) => {
    ledger.track(socket);
    serveUpgrade(req, socket, head, options.runtime, policy, options.authorities, ledger);
  });
  server.setTimeout(12e4);
  await new Promise((resolve2, reject) => {
    const failed = (error) => {
      unsubscribe();
      reject(error);
    };
    server.once("error", failed);
    server.listen(options.port, options.bind, () => {
      server.removeListener("error", failed);
      resolve2();
    });
  });
  const bound = server.address();
  const port = typeof bound === "object" && bound !== null ? bound.port : options.port;
  return {
    port,
    close: async () => {
      unsubscribe();
      ledger.destroyAll();
      server.closeAllConnections();
      await new Promise((resolve2) => {
        server.close(() => {
          resolve2();
        });
      });
    }
  };
}
function deniedPath(raw, runtime) {
  try {
    const path = decodeURIComponent(new URL(raw ?? "/", "http://relay.invalid").pathname);
    return (runtime.deniedPaths ?? []).some((prefix) => path === prefix || path.startsWith(prefix + "/"));
  } catch {
    return true;
  }
}

// src/state.ts
import { randomBytes as randomBytes6 } from "node:crypto";
import { mkdir as mkdir2, readFile as readFile2, rename, writeFile as writeFile2 } from "node:fs/promises";
import { join as join3 } from "node:path";
var STATE_VERSION = 2;
var STATE_FILE = "state.json";
var SECRET_MODE2 = 384;
function emptyState() {
  return {
    version: STATE_VERSION,
    signingKey: randomBytes6(32).toString("base64url"),
    devices: {},
    grants: {},
    peers: {}
  };
}
async function writeStateFile(file, state) {
  const temp = `${file}.${randomBytes6(6).toString("hex")}.tmp`;
  await writeFile2(temp, `${JSON.stringify(state, null, 2)}
`, { mode: SECRET_MODE2 });
  await rename(temp, file);
}
var RelayStore = class _RelayStore {
  constructor(file, state) {
    this.file = file;
    this.#state = state;
  }
  file;
  #state;
  #chain = Promise.resolve();
  #closed = false;
  /**
   * Load the state file, creating it when absent.
   * @param dir - the relay state directory; created with owner-only permissions.
   * @returns the open store.
   * @throws {Error} when the file exists but is unparsable or carries another format version — a
   * corrupt credential store must fail loud rather than silently reset to "no password set".
   */
  static async open(dir) {
    await mkdir2(dir, { recursive: true, mode: 448 });
    const file = join3(dir, STATE_FILE);
    let state;
    try {
      const raw = await readFile2(file, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed.version !== 1 && parsed.version !== STATE_VERSION) {
        throw new Error(`dsh-relay: ${file} has format version ${String(parsed.version)}, expected ${String(STATE_VERSION)}`);
      }
      if (typeof parsed.signingKey !== "string") {
        throw new Error(`dsh-relay: ${file} has no signing key, so it is not a relay state file`);
      }
      if (parsed.version === 1) {
        state = {
          version: STATE_VERSION,
          signingKey: parsed.signingKey,
          devices: parsed.devices ?? {},
          grants: parsed.grants ?? {},
          peers: {},
          ...parsed.password === void 0 ? {} : { password: parsed.password },
          ...parsed.certificate === void 0 ? {} : { certificate: parsed.certificate }
        };
        await writeStateFile(file, state);
      } else {
        state = {
          version: STATE_VERSION,
          signingKey: parsed.signingKey,
          devices: parsed.devices ?? {},
          grants: parsed.grants ?? {},
          peers: parsed.peers ?? {},
          ...parsed.password === void 0 ? {} : { password: parsed.password },
          ...parsed.certificate === void 0 ? {} : { certificate: parsed.certificate }
        };
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      state = emptyState();
      await writeStateFile(file, state);
    }
    return new _RelayStore(file, state);
  }
  /**
   * Current state, synchronously from memory.
   * @returns the live state object; treat it as read-only and mutate through {@link update}.
   */
  get state() {
    return this.#state;
  }
  /**
   * Apply one mutation and persist the result.
   * @param mutate - synchronous transform over a draft copy of the state.
   * @returns resolution after the new state is on disk.
   */
  async update(mutate) {
    const task = this.#chain.then(async () => {
      if (this.#closed) throw new Error("dsh-relay: state store is closed");
      const draft = structuredClone(this.#state);
      mutate(draft);
      await writeStateFile(this.file, draft);
      this.#state = draft;
    });
    this.#chain = task.then(() => void 0, () => void 0);
    return task;
  }
  /**
   * Drain queued writes and refuse further ones.
   * @returns resolution after the last queued write has landed.
   */
  async close() {
    const drained = this.#chain;
    this.#closed = true;
    await drained;
  }
};

// src/index.ts
var name = "relay";
var inject = ["webServer"];
var index_default = { name, inject, apply, Config };
function loggerFor(ctx) {
  const logger = ctx.get("logger");
  return {
    info: (message) => void (logger?.info?.(`[dsh-relay] ${message}`) ?? console.log(`[dsh-relay] ${message}`)),
    warn: (message) => void (logger?.warn?.(`[dsh-relay] ${message}`) ?? console.warn(`[dsh-relay] ${message}`))
  };
}
function apply(ctx, config) {
  const initial = plainConfig(config);
  assertCoherent(initial);
  for (const entry of [...initial.trustedHosts, ...initial.publicHostnames]) assertTrustedAuthority(entry);
  assertFrontable(ctx.webServer);
  const log = loggerFor(ctx);
  ctx.effect(() => {
    const supervisor = new Supervisor(ctx, log);
    const read = () => plainConfig(config);
    followSettings(ctx, () => {
      supervisor.apply(read());
    });
    supervisor.apply(read());
    return async () => {
      await supervisor.stop();
    };
  }, "dsh-relay: listeners");
}
function assertFrontable(webServer) {
  if (!isLoopbackAddress(webServer.host)) {
    throw new Error(
      `dsh-relay: the harness web server is bound to ${webServer.host}, so it is already reachable without going through this relay, which would protect nothing. Remove the webserver row override that sets its host (the DSH Mobile LAN patch sets 0.0.0.0) so the harness stays on 127.0.0.1, and restart.`
    );
  }
  if (webServer.protocol === "https:") {
    throw new Error(
      "dsh-relay: the harness web server is configured with tls, but the relay terminates TLS itself and forwards plain HTTP over loopback. Remove tls from the webserver row and configure the relay's own `tls` instead."
    );
  }
}
var Supervisor = class {
  /**
   * @param ctx - the plugin context passed through to each launch.
   * @param log - the relay's logging.
   */
  constructor(ctx, log) {
    this.ctx = ctx;
    this.log = log;
  }
  ctx;
  log;
  #generation = 0;
  #chain = Promise.resolve();
  #running;
  #applied;
  /**
   * Run the relay under a new configuration, replacing any current one.
   *
   * An unusable configuration leaves the running relay alone rather than
   * taking it down: a typo in a settings form should not cost the operator
   * their remote access until they can reach the machine to fix it.
   * @param config - the newly resolved configuration.
   */
  apply(config) {
    try {
      assertCoherent(config);
    } catch (error) {
      this.log.warn(`ignoring an unusable configuration, keeping the running one: ${String(error)}`);
      return;
    }
    const fingerprint = JSON.stringify(config);
    if (fingerprint === this.#applied) return;
    this.#applied = fingerprint;
    const mine = ++this.#generation;
    this.#chain = this.#chain.then(async () => {
      if (mine !== this.#generation) return;
      await this.#running?.stop();
      this.#running = void 0;
      if (mine !== this.#generation) return;
      try {
        this.#running = await start(this.ctx, config, this.log);
      } catch (error) {
        this.log.warn(`failed to start: ${String(error)}`);
      }
    }, () => void 0);
  }
  /**
   * Stop for good.
   * @returns resolution once the last transition has settled and the listeners are closed.
   */
  async stop() {
    this.#generation += 1;
    await this.#chain;
    await this.#running?.stop();
    this.#running = void 0;
  }
};
async function start(ctx, config, log) {
  const upstreamPort = ctx.webServer.port;
  if (upstreamPort === void 0) {
    throw new Error(
      "dsh-relay: the harness web server has not bound a port yet, so the relay has no upstream to proxy to. This is a mount-ordering change in the harness, not a configuration error."
    );
  }
  const dir = relayStateDir(ctx, config.stateDir);
  const store = await RelayStore.open(dir);
  const auth = new Authenticator(store, config);
  const sans = certificateSans(config.publicHostnames);
  const material = await loadCertificate({
    mode: config.tls,
    dir,
    certPath: config.tlsCertPath,
    keyPath: config.tlsKeyPath,
    sans,
    existing: store.state.certificate
  });
  const previousCertificate = store.state.certificate;
  if (material !== void 0 && (material.record.fingerprint !== previousCertificate?.fingerprint || material.record.sans.join(",") !== previousCertificate?.sans.join(","))) {
    await store.update((draft) => {
      draft.certificate = material.record;
    });
  }
  let missedAtStart = false;
  const session = new HarnessSessionResolver(ctx, () => {
    if (missedAtStart) log.info("harness browser session is available; proxied requests now authenticate");
  });
  if (await session.current() === void 0) {
    missedAtStart = true;
    log.info(
      "no harness browser-session secret yet; requests are forwarded unauthenticated until the harness writes it, and each one looks again, so no reload is needed."
    );
  }
  const runtime = {
    auth,
    config,
    target: {
      host: "127.0.0.1",
      port: upstreamPort,
      timeoutMs: config.proxyTimeoutMs,
      session
    },
    fingerprint: material?.record.fingerprint,
    log: (message) => {
      log.warn(message);
    }
  };
  const authorities = relayAuthorities(config);
  const primary = await startListener({ runtime, bind: config.bind, port: config.port, tls: material, authorities });
  const compat = config.compat.plainPort === 0 ? void 0 : await startListener({
    runtime,
    bind: config.bind,
    port: config.compat.plainPort,
    compat: true,
    authorities
  });
  if (compat !== void 0) runtime.plainPort = compat.port;
  const scheme = material === void 0 ? "http" : "https";
  runtime.pairingAddresses = () => pairingOrigins(systemInterfaces(), scheme, primary.port);
  const relayRoute = {
    kind: "prefix",
    path: RELAY_PREFIX,
    handler: (req, res) => {
      const address = req.socket.remoteAddress ?? "";
      const action = harnessOriginAction(req, isLoopbackAddress(address));
      if (action === "refuse") {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        res.end("not found");
        return;
      }
      const path = req.url ?? RELAY_PREFIX;
      if (action === "redirect") {
        const host = typeof req.headers.host === "string" ? req.headers.host : "127.0.0.1";
        const hostname3 = host.replace(/:\d+$/, "").replace(/^\[/, "").replace(/\]$/, "");
        res.writeHead(302, {
          location: `${scheme}://${hostname3}:${String(primary.port)}${path}`,
          "cache-control": "no-store"
        });
        res.end();
        return;
      }
      let url;
      try {
        url = new URL(path, "http://harness.invalid");
      } catch {
        res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
        res.end("bad request");
        return;
      }
      void handleRelayRoute(req, res, url, {
        auth,
        config,
        // The harness binds loopback, and the trust check above refused
        // anything that did not arrive as this machine's own client.
        identity: { credential: "loopback", privileged: true },
        address,
        origin: `http://127.0.0.1:${String(upstreamPort)}`,
        pairingAddresses: runtime.pairingAddresses ?? (() => []),
        fingerprint: material?.record.fingerprint,
        secure: false,
        now: Date.now()
      }).catch((error) => {
        log.warn(`failed to answer ${path} on the harness origin: ${String(error)}`);
        if (!res.headersSent) {
          res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
          res.end("relay error");
        }
      });
    }
  };
  const unroute = ctx.webServer.register(relayRoute);
  const untap = config.uiLink ? ctx.webServer.tapIndex(injectRelayLink) : () => void 0;
  const untapShim = ctx.webServer.tapIndex(injectSecureContextShim);
  const reachable = ["127.0.0.1", ...localAddresses()].map((address) => `${scheme}://${address}:${String(primary.port)}`).join(" ");
  log.info(`listening on ${reachable} (harness on 127.0.0.1:${String(upstreamPort)})`);
  if (material === void 0) {
    log.warn("serving plaintext: anything on the network path can read this traffic and the credentials on it");
  }
  if (compat !== void 0) {
    log.warn(`plain compatibility listener on port ${String(compat.port)}: DSH Mobile 0.5.0 only, no configuration access`);
  }
  if (!auth.hasPassword) {
    log.info(`no password set yet \u2014 open ${scheme}://127.0.0.1:${String(primary.port)}/relay/password on this machine to set one`);
  }
  const unadvertise = config.mdns ? await advertise({
    port: primary.port,
    plainPort: compat?.port,
    tls: config.tls,
    fingerprint: material?.record.fingerprint,
    name: config.mdnsName
  }, (message) => {
    log.warn(message);
  }) : async () => void 0;
  return {
    // One disposer, in reverse order of construction: cordis runs multiple
    // async disposers concurrently with no completion ordering, so anything
    // order-dependent belongs inside a single one.
    stop: async () => {
      unroute();
      untapShim();
      untap();
      await unadvertise();
      await compat?.close();
      await primary.close();
      auth.dispose();
      await store.close();
    }
  };
}
export {
  Config,
  apply,
  index_default as default,
  inject,
  name,
  plainConfig
};
