#!/usr/bin/env bash
set -euo pipefail

# Manages a persistent self-signed macOS code signing certificate ("Conductor Local Signing")
# so local builds (`pnpm package:mac` / `pnpm package:dir`) and GitHub Actions (`CSC_LINK` /
# `CSC_KEY_PASSWORD`) share the exact same Designated Requirement across updates, preserving
# macOS TCC permissions (Documents, Full Disk Access, Microphone, etc.).

CERT_NAME="${CONDUCTOR_CODESIGN_IDENTITY:-Conductor Local Signing}"
SIGNING_DIR="${CONDUCTOR_SIGNING_DIR:-${HOME}/.config/conductor/signing}"
CERT_SLUG="${CONDUCTOR_SIGNING_SLUG:-conductor-local-signing}"
P12_PATH="${CONDUCTOR_SIGNING_P12_PATH:-${SIGNING_DIR}/${CERT_SLUG}.p12}"
PASS_PATH="${CONDUCTOR_SIGNING_PASS_PATH:-${SIGNING_DIR}/${CERT_SLUG}.pass}"
CRT_PATH="${CONDUCTOR_SIGNING_CRT_PATH:-${SIGNING_DIR}/${CERT_SLUG}.crt}"
LOGIN_KEYCHAIN="${CONDUCTOR_LOGIN_KEYCHAIN:-${HOME}/Library/Keychains/login.keychain-db}"
SKIP_LOGIN_KEYCHAIN_IMPORT="${CONDUCTOR_SKIP_LOGIN_KEYCHAIN_IMPORT:-0}"
OPENSSL_BIN="/usr/bin/openssl"
SECURITY_BIN="/usr/bin/security"

ACTION="setup"
FORCE_REGENERATE=0

usage() {
  cat <<EOF
Usage: bash scripts/setup-macos-signing.sh [options]

Options:
  (default)                Create "${CERT_NAME}" in ${SIGNING_DIR} if missing
                           and import it into the login keychain (idempotent).
  --status                 Show current signing certificate, keychain, and /Applications/Conductor.app status.
  --trust                  Mark "${CERT_NAME}" as trusted for Code Signing in the login keychain
                           (triggers a macOS Touch ID / password authorization prompt).
  --print-github-secrets   Print safe 'gh secret set' commands for GitHub Actions (CSC_LINK / CSC_KEY_PASSWORD).
  --apply-github-secrets   Upload CSC_LINK and CSC_KEY_PASSWORD to GitHub Actions via 'gh secret set'.
  --force-regenerate       Regenerate a brand-new certificate (WARNING: changes certificate hash and resets TCC).
  -h, --help               Show this help message.
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --status)
      ACTION="status"
      shift
      ;;
    --trust)
      ACTION="trust"
      shift
      ;;
    --print-github-secrets)
      ACTION="print-github-secrets"
      shift
      ;;
    --apply-github-secrets)
      ACTION="apply-github-secrets"
      shift
      ;;
    --force-regenerate)
      FORCE_REGENERATE=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "ERROR: Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [ "$(uname -s)" != "Darwin" ]; then
  echo "ERROR: setup-macos-signing.sh is only supported on macOS." >&2
  exit 1
fi

if [ ! -x "${OPENSSL_BIN}" ]; then
  OPENSSL_BIN="$(command -v openssl || true)"
fi
if [ -z "${OPENSSL_BIN}" ] || [ ! -x "${OPENSSL_BIN}" ]; then
  echo "ERROR: openssl not found." >&2
  exit 1
fi

cert_sha1_fingerprint() {
  local crt_file="$1"
  "${OPENSSL_BIN}" x509 -in "${crt_file}" -noout -fingerprint -sha1 \
    | sed 's/^.*=//; s/://g' \
    | tr '[:upper:]' '[:lower:]'
}

cert_subject() {
  local crt_file="$1"
  "${OPENSSL_BIN}" x509 -in "${crt_file}" -noout -subject | sed 's/^subject=[[:space:]]*//'
}

cert_dates() {
  local crt_file="$1"
  "${OPENSSL_BIN}" x509 -in "${crt_file}" -noout -dates | tr '\n' ' ' | sed 's/[[:space:]]*$//'
}

is_cert_in_keychain_by_sha1() {
  local expected_sha1="$1"
  local keychain_path="$2"
  if [ ! -f "${keychain_path}" ]; then
    return 1
  fi
  local matches
  matches="$("${SECURITY_BIN}" find-certificate -a -Z -c "${CERT_NAME}" "${keychain_path}" 2>/dev/null || true)"
  printf '%s\n' "${matches}" \
    | awk '/SHA-1 hash:/ {print tolower($3)}' \
    | grep -Fxq "${expected_sha1}"
}

is_cert_trusted_for_codesigning() {
  local expected_sha1="$1"
  local valid_list
  valid_list="$("${SECURITY_BIN}" find-identity -v -p codesigning 2>/dev/null || true)"
  printf '%s\n' "${valid_list}" \
    | awk '{print tolower($2)}' \
    | grep -Fxq "${expected_sha1}"
}

print_status() {
  echo "=== Conductor macOS Code Signing Status ==="
  echo "Certificate CN : ${CERT_NAME}"
  echo "Signing Dir    : ${SIGNING_DIR}"
  echo "PKCS#12 Path   : ${P12_PATH} ($([ -f "${P12_PATH}" ] && echo "present" || echo "missing"))"
  echo "Password File  : ${PASS_PATH} ($([ -f "${PASS_PATH}" ] && echo "present" || echo "missing"))"
  echo "Public Cert    : ${CRT_PATH} ($([ -f "${CRT_PATH}" ] && echo "present" || echo "missing"))"

  if [ -f "${CRT_PATH}" ]; then
    local sha1
    sha1="$(cert_sha1_fingerprint "${CRT_PATH}")"
    echo "SHA-1 Root Hash: ${sha1}"
    echo "Subject        : $(cert_subject "${CRT_PATH}")"
    echo "Validity       : $(cert_dates "${CRT_PATH}")"
    echo "Expected DR    : identifier \"com.conductor.app\" and certificate root = H\"${sha1}\""
    if [ -f "${LOGIN_KEYCHAIN}" ] && is_cert_in_keychain_by_sha1 "${sha1}" "${LOGIN_KEYCHAIN}"; then
      echo "Login Keychain : imported (${LOGIN_KEYCHAIN})"
    else
      echo "Login Keychain : not imported in ${LOGIN_KEYCHAIN}"
    fi
    if is_cert_trusted_for_codesigning "${sha1}"; then
      echo "Keychain Trust : trusted for Code Signing (valid identity in security find-identity -v)"
    else
      echo "Keychain Trust : not marked Always Trust yet (local/CI builds still sign headlessly via .p12;"
      echo "                 optional: run 'pnpm signing:trust' to trust in Keychain Access via Touch ID/password)"
    fi
  fi

  if [ -d "/Applications/Conductor.app" ]; then
    echo ""
    echo "=== Installed /Applications/Conductor.app ==="
    /usr/bin/codesign -dv --verbose=2 /Applications/Conductor.app 2>&1 \
      | grep -E '^(Executable|Identifier|Format|CodeDirectory|Signature|Authority|Info\.plist|TeamIdentifier)' || true
    /usr/bin/codesign -d -r- /Applications/Conductor.app 2>&1 || true
  fi
}

generate_certificate_if_needed() {
  mkdir -p "${SIGNING_DIR}"
  chmod 700 "${SIGNING_DIR}"

  if [ "${FORCE_REGENERATE}" -eq 0 ] && [ -f "${P12_PATH}" ] && [ -f "${PASS_PATH}" ] && [ -f "${CRT_PATH}" ]; then
    local existing_sha1
    existing_sha1="$(cert_sha1_fingerprint "${CRT_PATH}")"
    echo "[signing:setup] Reusing existing '${CERT_NAME}' certificate (SHA-1: ${existing_sha1})."
    return 0
  fi

  if [ "${FORCE_REGENERATE}" -eq 1 ]; then
    echo "[signing:setup] WARNING: Regenerating '${CERT_NAME}' (--force-regenerate). Certificate SHA-1 will change."
  else
    echo "[signing:setup] Generating new fixed self-signed code signing certificate '${CERT_NAME}'..."
  fi

  local tmp_dir
  tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/conductor-cert-gen.XXXXXX")"
  chmod 700 "${tmp_dir}"
  trap 'rm -rf "${tmp_dir}"' RETURN

  local key_file="${tmp_dir}/cert.key"
  local crt_file="${tmp_dir}/cert.crt"
  local p12_file="${tmp_dir}/cert.p12"
  local pass_file="${tmp_dir}/cert.pass"
  local cnf_file="${tmp_dir}/openssl.cnf"

  "${OPENSSL_BIN}" rand -base64 32 | tr -d '\r\n' > "${pass_file}"
  chmod 600 "${pass_file}"

  cat > "${cnf_file}" <<EOF
[req]
distinguished_name = req_distinguished_name
x509_extensions = v3_codesign
prompt = no

[req_distinguished_name]
CN = ${CERT_NAME}
O = Conductor

[v3_codesign]
basicConstraints = critical, CA:FALSE
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid:always
EOF

  "${OPENSSL_BIN}" req -x509 -newkey rsa:2048 -sha256 -days 3650 -nodes \
    -config "${cnf_file}" \
    -keyout "${key_file}" \
    -out "${crt_file}" 2>/dev/null

  # Check if openssl supports/requires -legacy (OpenSSL 3+/4+ vs macOS LibreSSL)
  local legacy_args=()
  if "${OPENSSL_BIN}" pkcs12 -help 2>&1 | grep -q -- "-legacy"; then
    legacy_args=(-legacy)
  fi

  "${OPENSSL_BIN}" pkcs12 -export "${legacy_args[@]+"${legacy_args[@]}"}" \
    -inkey "${key_file}" \
    -in "${crt_file}" \
    -name "${CERT_NAME}" \
    -out "${p12_file}" \
    -passout "file:${pass_file}"

  chmod 600 "${p12_file}"
  chmod 644 "${crt_file}"

  mv "${pass_file}" "${PASS_PATH}"
  mv "${p12_file}" "${P12_PATH}"
  mv "${crt_file}" "${CRT_PATH}"
  chmod 600 "${PASS_PATH}" "${P12_PATH}"
  chmod 644 "${CRT_PATH}"

  local new_sha1
  new_sha1="$(cert_sha1_fingerprint "${CRT_PATH}")"
  echo "[signing:setup] Created '${CERT_NAME}' (SHA-1: ${new_sha1}) at ${SIGNING_DIR}"
}

import_into_login_keychain_if_needed() {
  if [ "${SKIP_LOGIN_KEYCHAIN_IMPORT}" = "1" ]; then
    return 0
  fi
  if [ ! -f "${LOGIN_KEYCHAIN}" ]; then
    echo "[signing:setup] Login keychain not found at ${LOGIN_KEYCHAIN}; skipping login keychain import."
    return 0
  fi

  local sha1
  sha1="$(cert_sha1_fingerprint "${CRT_PATH}")"
  if is_cert_in_keychain_by_sha1 "${sha1}" "${LOGIN_KEYCHAIN}"; then
    echo "[signing:setup] Certificate '${CERT_NAME}' (SHA-1: ${sha1}) is already in ${LOGIN_KEYCHAIN}."
    return 0
  fi

  local p12_pass
  p12_pass="$(cat "${PASS_PATH}")"
  if "${SECURITY_BIN}" import "${P12_PATH}" \
    -k "${LOGIN_KEYCHAIN}" \
    -P "${p12_pass}" \
    -T /usr/bin/codesign >/dev/null 2>&1; then
    echo "[signing:setup] Imported '${CERT_NAME}' into ${LOGIN_KEYCHAIN}."
  else
    echo "[signing:setup] NOTE: Could not import into ${LOGIN_KEYCHAIN} non-interactively (keychain may be locked)."
    echo "                Local builds will still sign automatically using ${P12_PATH}."
  fi
}

print_github_secrets_instructions() {
  if [ ! -f "${P12_PATH}" ] || [ ! -f "${PASS_PATH}" ]; then
    echo "ERROR: Certificate files not found in ${SIGNING_DIR}. Run 'pnpm signing:setup' first." >&2
    exit 1
  fi
  local sha1
  sha1="$(cert_sha1_fingerprint "${CRT_PATH}")"
  cat <<EOF
=== GitHub Actions Code Signing Secrets (CSC_LINK / CSC_KEY_PASSWORD) ===
Certificate CN : ${CERT_NAME}
SHA-1 Root Hash: ${sha1}

Run the following two commands (authenticated with 'gh auth status') to upload the exact same
signing certificate to GitHub Actions so CI releases and macOS self-updates preserve TCC grants:

  base64 -i "${P12_PATH}" | tr -d '\r\n ' | gh secret set CSC_LINK
  gh secret set CSC_KEY_PASSWORD < "${PASS_PATH}"
EOF
}

apply_github_secrets() {
  if [ ! -f "${P12_PATH}" ] || [ ! -f "${PASS_PATH}" ]; then
    echo "ERROR: Certificate files not found in ${SIGNING_DIR}. Run 'pnpm signing:setup' first." >&2
    exit 1
  fi
  if ! command -v gh >/dev/null 2>&1; then
    echo "ERROR: GitHub CLI ('gh') is not installed." >&2
    exit 1
  fi
  gh auth status >/dev/null
  base64 -i "${P12_PATH}" | tr -d '\r\n ' | gh secret set CSC_LINK
  gh secret set CSC_KEY_PASSWORD < "${PASS_PATH}"
  echo "[signing:setup] Successfully updated CSC_LINK and CSC_KEY_PASSWORD secrets via gh."
}

trust_certificate_interactively() {
  if [ ! -f "${CRT_PATH}" ]; then
    echo "ERROR: Public certificate not found at ${CRT_PATH}. Run 'pnpm signing:setup' first." >&2
    exit 1
  fi
  local sha1
  sha1="$(cert_sha1_fingerprint "${CRT_PATH}")"
  if is_cert_trusted_for_codesigning "${sha1}"; then
    echo "[signing:trust] '${CERT_NAME}' (SHA-1: ${sha1}) is already trusted for Code Signing."
    return 0
  fi
  echo "[signing:trust] Requesting macOS Certificate Trust Settings update for '${CERT_NAME}'..."
  echo "                Please approve the macOS Touch ID / login password dialog when prompted."
  "${SECURITY_BIN}" add-trusted-cert -r trustRoot -p codeSign -k "${LOGIN_KEYCHAIN}" "${CRT_PATH}"
  echo "[signing:trust] Trust settings updated."
}

case "${ACTION}" in
  status)
    print_status
    ;;
  print-github-secrets)
    print_github_secrets_instructions
    ;;
  apply-github-secrets)
    apply_github_secrets
    ;;
  trust)
    generate_certificate_if_needed
    import_into_login_keychain_if_needed
    trust_certificate_interactively
    print_status
    ;;
  setup)
    generate_certificate_if_needed
    import_into_login_keychain_if_needed
    echo ""
    print_status
    echo ""
    print_github_secrets_instructions
    ;;
esac
