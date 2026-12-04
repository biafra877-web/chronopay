# Security Policy

## Scope

This security policy covers all components of the ChronoPay monorepo:

* **Soroban Smart Contracts:** `contracts/payroll-treasury` and `contracts/employer-registry`
* **TypeScript SDK:** `packages/sdk`
* **Payroll API, Auth & Event Indexer:** `apps/api`
* **Web Dashboard:** `apps/web`

## Reporting a Vulnerability

**Please do not open public GitHub issues for security vulnerabilities.**

Instead, report vulnerabilities privately through GitHub Security Advisories:

* <https://github.com/biafra877-web/chronopay/security/advisories/new>

### What to Include

To help us reproduce and resolve the issue quickly, please include:

* The affected contract, endpoint, or package
* Step-by-step reproduction instructions or a proof-of-concept test
* Potential impact (e.g., treasury solvency bypass, unauthorized withdrawal, auth bypass, indexer spoofing)
* Any suggested remediation, if known

### Response Timeline

* **Acknowledgement:** Within **72 hours** of report submission.
* **Triage & Assessment:** Within **7 days**, including severity assessment and planned fix timeline.
* **Disclosure:** We ask that you allow us reasonable time to patch and verify the fix before any public disclosure.
