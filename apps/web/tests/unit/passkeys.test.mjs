import assert from "node:assert/strict";
import test from "node:test";
import {
  answerWithPasskey,
  creationOptions,
  makePasskey,
  mayHoldPasskeys,
  PasskeyError,
  passkeyProblem,
  requestOptions,
  toBase64Url,
} from "../../src/lib/passkeys.ts";

const CREATION = {
  challenge: "-__-",
  rp: { id: "chat.example", name: "Nacho" },
  user: { id: "AQID", name: "ada@example.com", displayName: "ada@example.com" },
  pubKeyCredParams: [{ type: "public-key", alg: -7 }],
  excludeCredentials: [{ type: "public-key", id: "BAU", transports: ["internal"] }],
  authenticatorSelection: { residentKey: "preferred", userVerification: "preferred" },
  attestation: "none",
  timeout: 300000,
};
const REQUEST = {
  challenge: "-__-",
  rpId: "chat.example",
  allowCredentials: [{ type: "public-key", id: "BAU", transports: ["usb", "nfc"] }],
  userVerification: "preferred",
  timeout: 300000,
};

function buffer(...bytes) {
  return new Uint8Array(bytes).buffer;
}

// Stands in for `navigator.credentials`, which Node does not have.
async function withCredentials(credentials, run) {
  const before = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { value: { credentials }, configurable: true });
  try {
    await run();
  } finally {
    if (before === undefined) {
      delete globalThis.navigator;
    } else {
      Object.defineProperty(globalThis, "navigator", before);
    }
  }
}

test("binary values go out in base64url without padding", () => {
  assert.equal(toBase64Url(buffer()), "");
  assert.equal(toBase64Url(buffer(0xfb, 0xff, 0xfe)), "-__-");
  assert.equal(toBase64Url(buffer(4, 5)), "BAU");
});

test("the options for the browser carry bytes where the server's carry base64url", () => {
  const creation = creationOptions(CREATION);
  assert.deepEqual([...creation.challenge], [0xfb, 0xff, 0xfe]);
  assert.deepEqual([...creation.user.id], [1, 2, 3]);
  assert.equal(creation.user.name, "ada@example.com");
  assert.deepEqual([...creation.excludeCredentials[0].id], [4, 5]);
  assert.deepEqual(creation.excludeCredentials[0].transports, ["internal"]);
  assert.deepEqual(creation.rp, CREATION.rp);
  assert.deepEqual(creation.pubKeyCredParams, CREATION.pubKeyCredParams);
  assert.equal(creation.attestation, "none");
  assert.equal(creation.timeout, 300000);

  const request = requestOptions(REQUEST);
  assert.deepEqual([...request.challenge], [0xfb, 0xff, 0xfe]);
  assert.deepEqual([...request.allowCredentials[0].id], [4, 5]);
  assert.equal(request.rpId, "chat.example");
});

test("a value that is no base64url ends the attempt", () => {
  assert.throws(() => requestOptions({ ...REQUEST, challenge: "not base64url!" }), PasskeyError);
});

test("a new passkey goes to the server as the browser reports it", async () => {
  const { signal } = new AbortController();
  let asked;
  const response = { clientDataJSON: buffer(1), attestationObject: buffer(2), getTransports: () => ["internal"] };
  await withCredentials(
    {
      create: async (options) => {
        asked = options;
        return { id: "BAU", response };
      },
    },
    async () => {
      assert.deepEqual(await makePasskey(CREATION, signal), {
        id: "BAU",
        clientDataJSON: "AQ",
        attestationObject: "Ag",
        transports: ["internal"],
      });
    },
  );
  assert.equal(asked.signal, signal);
  assert.equal(asked.publicKey.rp.id, "chat.example");
  // A browser that does not say how the authenticator is reached.
  const silent = { ...response, getTransports: undefined };
  await withCredentials({ create: async () => ({ id: "BAU", response: silent }) }, async () => {
    assert.equal("transports" in (await makePasskey(CREATION, signal)), false);
  });
});

test("the answer of a passkey goes to the server with the handle only if there is one", async () => {
  const { signal } = new AbortController();
  const response = { clientDataJSON: buffer(1), authenticatorData: buffer(2), signature: buffer(3), userHandle: null };
  const answer = { id: "BAU", clientDataJSON: "AQ", authenticatorData: "Ag", signature: "Aw" };
  await withCredentials({ get: async () => ({ id: "BAU", response }) }, async () => {
    assert.deepEqual(await answerWithPasskey(REQUEST, signal), answer);
  });
  await withCredentials(
    { get: async () => ({ id: "BAU", response: { ...response, userHandle: buffer(4) } }) },
    async () => {
      assert.deepEqual(await answerWithPasskey(REQUEST, signal), { ...answer, userHandle: "BA" });
    },
  );
});

test("what the browser refuses with says why there is no passkey", async () => {
  const { signal } = new AbortController();
  for (const [name, problem] of [
    ["NotAllowedError", "cancelled"],
    ["AbortError", "cancelled"],
    ["InvalidStateError", "exists"],
    ["SecurityError", "failed"],
    ["NotSupportedError", "failed"],
  ]) {
    const refuse = async () => {
      throw new DOMException("refused", name);
    };
    await withCredentials({ create: refuse, get: refuse }, async () => {
      await assert.rejects(makePasskey(CREATION, signal), (error) => passkeyProblem(error) === problem, name);
      await assert.rejects(answerWithPasskey(REQUEST, signal), (error) => passkeyProblem(error) === problem, name);
    });
  }
  await withCredentials({ create: async () => null, get: async () => null }, async () => {
    await assert.rejects(makePasskey(CREATION, signal), (error) => passkeyProblem(error) === "failed");
    await assert.rejects(answerWithPasskey(REQUEST, signal), (error) => passkeyProblem(error) === "failed");
  });
  assert.equal(passkeyProblem(new Error("other")), null);
});

test("a passkey needs a host name, not an IP address", () => {
  for (const hostname of ["chat.example", "localhost", "app.nacho.localhost", "10.example"]) {
    assert.equal(mayHoldPasskeys(hostname), true, hostname);
  }
  for (const hostname of ["192.0.2.10", "127.0.0.1", "[::1]", "[2001:db8::1]"]) {
    assert.equal(mayHoldPasskeys(hostname), false, hostname);
  }
});
