import { Buffer } from "node:buffer";
import { z } from "zod";

export const API_BASE = "https://ibanchecker.cash/api/v1";

export const SERVER_INFO = { name: "ibanchecker-mcp", version: "1.5.0" };

export function makeCall(getHeaders) {
  return async function call(path, init = {}) {
    let res;
    try {
      res = await fetch(`${API_BASE}${path}`, { headers: getHeaders(), ...init });
    } catch (err) {
      return {
        content: [{ type: "text", text: `Request to ibanchecker.cash failed: ${err?.message ?? String(err)}` }],
        isError: true,
      };
    }

    const type = res.headers.get("content-type")?.split(";")[0] ?? "";
    if (res.ok && type.startsWith("image/")) {
      const image = Buffer.from(await res.arrayBuffer());
      return { content: [{ type: "image", data: image.toString("base64"), mimeType: type }] };
    }

    const raw = await res.text();
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      data = raw;
    }

    if (!res.ok) {
      const hint =
        res.status === 401
          ? " (every tool except get_iban_format needs an API key: IBANCHECKER_API_KEY when running locally, an Authorization: Bearer header on the hosted server; a free key covers 100 requests a month of single validation)"
          : res.status === 403
            ? " (this key's plan does not include the tool and the error names the plan that does; a free key can try it after signing in at ibanchecker.cash/dashboard with the same address)"
            : res.status === 429
              ? " (limit reached: the monthly quota is shared by all keys of the same email address, 100 requests on the Free plan, and a call that costs more than what is left is refused; format lookups are limited to 100 an hour per IP, with or without a key)"
              : "";
      const detail = typeof data === "string" ? data : JSON.stringify(data, null, 2);
      return {
        content: [{ type: "text", text: `ibanchecker.cash API error ${res.status}${hint}:\n${detail}` }],
        isError: true,
      };
    }

    return {
      content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }],
    };
  };
}

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

export function registerTools(server, call) {
  server.registerTool(
    "validate_iban",
    {
      title: "Validate IBAN",
      description:
        "Validate a single International Bank Account Number (IBAN) against the official ISO 13616 structure for its country.\n\n" +
        "What it checks: the country code, total length for that country, the national BBAN structure, and the MOD-97 check digits. " +
        "When the bank/branch code maps to a known institution, the response also includes the bank name, BIC/SWIFT code, and country.\n\n" +
        "Returns JSON with `valid` (boolean), `iban`, `formatted`, `country`, `country_name`, `check_digits`, `bban`, and, when the bank is recognized, `bank_name`, `bic`, `bank_code`, `bank_city`, `bank_logo`, `sepa` and `national_check_valid`. " +
        "`bank_logo` is the bank's logo as the ibanchecker.cash result card shows it: `on_light` and `on_dark` file URLs, `dark_needs_light_backing` (true when the dark file should sit on a light chip) and `format` (svg, png or webp). Logos come with the Basic plan and above: on the Free plan, trial calls included, `bank_logo` is always null. On a paid plan it is null when no verified logo is held for the bank, or when the bank code belongs to an institution other than the BIC's holder. Logos are the banks' trademarks, provided to identify the bank. " +
        "`payment_check` (Basic plan and above) is what to read before paying a valid IBAN: `bank_status` (active, merged, closed, or null when no bank is held for the code), `bank_code_withdrawn`, and `warnings`, each with a `code` (BANK_MERGED, BANK_CLOSED, BANK_CODE_WITHDRAWN, BANK_NOTICE, SORT_CODE_MISMATCH, NATIONAL_CHECK_FAILED), a `message`, and the bank's `successor` and the notice's `source` where one is held. It never changes `valid`, and it does not say whether the account exists or whose it is. " +
        "`schemes` (Starter plan and above) is the bank's place in the EPC registers today: `sct`, `sct_inst`, `sdd_core`, `sdd_b2b` and `vop`, each true, false or null when not known; all five are null for a closed or merged bank. Both are null below their plan, on trial calls and for an invalid IBAN. " +
        "An invalid IBAN still returns a result, with `valid: false`, an `error` message and an `error_code` (e.g. INVALID_CHECKSUM, INVALID_LENGTH, UNKNOWN_COUNTRY); it does not throw.\n\n" +
        "Use this when you have one account number to verify. For many IBANs prefer `validate_bulk_ibans`; to pull IBANs out of prose use `extract_ibans_from_text` first. " +
        "No account data is stored; validation runs in memory and is discarded. Requires an API key; a free key from ibanchecker.cash/api-docs covers 100 requests a month.",
      inputSchema: {
        iban: z
          .string()
          .min(5)
          .describe(
            "A single IBAN to validate. Case-insensitive; spaces are tolerated and ignored (e.g. 'DE89 3704 0044 0532 0130 00' or 'GB29NWBK60161331926819')."
          ),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    ({ iban }) => call("/validate", { method: "POST", body: JSON.stringify({ iban }) })
  );

  server.registerTool(
    "validate_bulk_ibans",
    {
      title: "Validate Multiple IBANs",
      description:
        "Validate a batch of up to 100 IBANs in one call, applying the same ISO 13616 checks as `validate_iban` (country, length, BBAN structure, MOD-97).\n\n" +
        "Returns JSON with `count`, `valid_count`, `invalid_count` and `results`, one entry per IBAN in input order, each shaped like a `validate_iban` result.\n\n" +
        "Use this instead of calling `validate_iban` in a loop when checking a list (e.g. a payment file or a column of supplier accounts). The limit of 100 is this tool's own, because the results go into the conversation; split a longer list into multiple calls. " +
        "Account numbers are validated in memory and never stored. Requires an API key on the Basic plan or above; a free key whose address has a verified ibanchecker.cash account can try it with up to 10 IBANs per call. Each IBAN counts as one request.",
      inputSchema: {
        ibans: z
          .array(z.string().min(5))
          .min(1)
          .max(100)
          .describe(
            "Array of 1 to 100 IBAN strings to validate. Case-insensitive; spaces are tolerated. Order is preserved in the response."
          ),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    ({ ibans }) => call("/validate/bulk", { method: "POST", body: JSON.stringify({ ibans }) })
  );

  server.registerTool(
    "extract_ibans_from_text",
    {
      title: "Extract IBANs From Text",
      description:
        "Scan a free-form block of text and pull out every candidate IBAN, then validate each one.\n\n" +
        "Useful for unstructured sources such as emails, invoices, PDFs pasted as text, or chat messages where IBANs appear inline and may be split by spaces or surrounded by other words. " +
        "Returns JSON with `count`, `valid_count`, `invalid_count` and `results`, one `validate_iban`-shaped entry per IBAN found; text containing no IBAN returns an empty list rather than an error.\n\n" +
        "Use this as the first step when the account number is buried in prose; pass the extracted IBANs to `validate_bulk_ibans` only if you need to re-check them separately. Input text is processed in memory and not stored. " +
        "Requires an API key on the Growth plan or above; a free key whose address has a verified ibanchecker.cash account can try it with up to 5,000 characters per call. Each IBAN found counts as one request.",
      inputSchema: {
        text: z
          .string()
          .min(1)
          .describe(
            "Arbitrary text to scan for IBANs, e.g. the body of an email or invoice. IBANs may be split across spaces or embedded in sentences."
          ),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    ({ text }) => call("/extract", { method: "POST", body: JSON.stringify({ text }) })
  );

  server.registerTool(
    "get_iban_format",
    {
      title: "Get Country IBAN Format",
      description:
        "Return the IBAN format specification for a country, covering 92 supported IBAN-using countries.\n\n" +
        "Returns JSON describing the country's total IBAN length, the BBAN layout (bank code, branch code, and account number positions and lengths), an example IBAN, and the SEPA-membership flag. " +
        "Use this to understand or display how a country's IBAN is structured, to build input masks, or to explain a validation failure, not to validate a specific number (use `validate_iban` for that). " +
        "An unsupported or unknown country code returns an error result describing the problem. Works without an API key; limited to 100 requests an hour per IP, with or without one.",
      inputSchema: {
        country_code: z
          .string()
          .length(2)
          .regex(/^[A-Za-z]{2}$/)
          .describe(
            "Two-letter ISO 3166-1 alpha-2 country code, case-insensitive (e.g. 'DE' for Germany, 'GB' for the United Kingdom, 'FR' for France)."
          ),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    ({ country_code }) => call(`/formats/${country_code.toUpperCase()}`)
  );

  server.registerTool(
    "lookup_bic",
    {
      title: "Look Up Bank by BIC/SWIFT",
      description:
        "Look up a financial institution by its BIC (Business Identifier Code, also called SWIFT code) and return the matching bank's details.\n\n" +
        "Accepts an 8- or 11-character BIC. The last three characters of an 11-character BIC name a branch or, in some banking networks, a member bank, so the first eight do not always identify a single institution. Returns JSON with `bic`, `bic8`, `bank_name`, `bank_logo` (same shape as in `validate_iban`; filled on the Basic plan and above, always null on the Free plan and on trial calls, and null on a paid plan when no verified logo is held), `city`, `country_code`, `country_name`, `sepa`, the institution `type` and its `status`, plus `address`, `postal_code`, `schemes` (`sct`, `sct_inst`, `sdd_core`, `sdd_b2b`, `vop`: the bank's EPC register listings today), `lei` and `lei_lapsed_since`, `registered_office` and `parent_company`. Every field is present and a value not held is null. " +
        "Use this to resolve a BIC to a human-readable bank, to confirm a SWIFT code is real, or to enrich a validated IBAN with institution details. " +
        "An unknown or malformed BIC returns an error result rather than a guess; codes are never fabricated. " +
        "Requires an API key on the Basic plan or above, or a free key whose address has a verified ibanchecker.cash account.",
      inputSchema: {
        bic: z
          .string()
          .min(8)
          .max(11)
          .regex(/^[A-Za-z0-9]{8}([A-Za-z0-9]{3})?$/)
          .describe(
            "An 8- or 11-character ISO 9362 BIC/SWIFT code, case-insensitive (e.g. 'DEUTDEFF' or 'DEUTDEFF500')."
          ),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    ({ bic }) => call(`/swift/${bic.toUpperCase()}`)
  );

  server.registerTool(
    "create_payment_qr",
    {
      title: "Create Payment QR Code",
      description:
        "Draw the EPC payment QR code (also called GiroCode) for a SEPA account and return it as a PNG image. Banking apps read it to fill in a SEPA transfer in euros; it does not make a payment.\n\n" +
        "Needs the beneficiary's `iban` and `name`. Give `reference` (free text) or `structured_reference` (ISO 11649, RF...), not both. " +
        "Use the values exactly as the user gave them and never fill in a missing IBAN, name or amount by guessing: whoever scans the code pays the account in it. " +
        "A field that cannot go into the code returns an error result with the code INVALID_QR_FIELD and the field's name, and uses no request. Nothing is stored. " +
        "Requires an API key on the Basic plan or above, or a free key whose address has a verified ibanchecker.cash account. Each code counts as one request.",
      inputSchema: {
        iban: z.string().min(5).describe("The beneficiary's IBAN, a SEPA account. Spaces are tolerated."),
        name: z.string().min(1).max(70).describe("The beneficiary's name, up to 70 characters. Not the bank's name."),
        amount: z
          .string()
          .regex(/^\d{1,9}(\.\d{1,2})?$/)
          .optional()
          .describe("Amount in euros with a point as the decimal separator, 0.01 to 999999999.99 (e.g. '49.90'). Leave out to let the payer enter it."),
        reference: z.string().max(140).optional().describe("Free-text remittance information, up to 140 characters (e.g. 'Invoice 2026-118')."),
        structured_reference: z
          .string()
          .optional()
          .describe("ISO 11649 creditor reference (e.g. 'RF18539007547034'), instead of `reference`."),
        bic: z
          .string()
          .regex(/^[A-Za-z0-9]{8}([A-Za-z0-9]{3})?$/)
          .optional()
          .describe("The bank's BIC. Needed only for an account outside the EEA whose bank is not in the directory."),
        purpose: z.string().max(4).optional().describe("Purpose code of up to four characters (e.g. 'SUPP')."),
        info: z.string().max(70).optional().describe("Note to the payer, up to 70 characters."),
        size: z.number().int().min(128).max(2048).optional().describe("Width of the image in pixels, 128 to 2048. 512 unless set."),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    (input) => call("/qr", { method: "POST", body: JSON.stringify({ ...input, format: "png" }) })
  );
}
