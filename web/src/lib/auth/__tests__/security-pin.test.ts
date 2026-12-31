import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isSecurityPinRequired, verifySecurityPin } from "../security-pin";

describe("account security PIN helpers", () => {
  it("requires a security PIN for binukadin2009@gmail.com (case/whitespace insensitive)", () => {
    assert.equal(isSecurityPinRequired("binukadin2009@gmail.com"), true);
    assert.equal(isSecurityPinRequired("  BINUKADIN2009@GMAIL.COM "), true);
    assert.equal(isSecurityPinRequired("other@gmail.com"), false);
    assert.equal(isSecurityPinRequired(null), false);
    assert.equal(isSecurityPinRequired(undefined), false);
  });

  it("verifies code 2004 for binukadin2009@gmail.com and rejects incorrect codes", () => {
    assert.equal(verifySecurityPin("binukadin2009@gmail.com", "2004"), true);
    assert.equal(verifySecurityPin("BINUKADIN2009@GMAIL.COM", "2 0 0 4"), true);
    assert.equal(verifySecurityPin("binukadin2009@gmail.com", "2005"), false);
    assert.equal(verifySecurityPin("binukadin2009@gmail.com", "200"), false);
    assert.equal(verifySecurityPin("binukadin2009@gmail.com", "20041"), false);
    assert.equal(verifySecurityPin("other@gmail.com", "2004"), false);
  });
});
