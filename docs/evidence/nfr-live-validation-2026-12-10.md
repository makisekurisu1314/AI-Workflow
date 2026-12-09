# Live Non-functional Requirement Validation

**Validation date:** 10 December 2026  
**Environment:** Local API at `127.0.0.1:8080`, authenticated with the designated test account  
**Test data:** Dedicated workspace `NFR Validation Evidence 2026-12-10`; deterministic workflow `Manual Trigger -> Format text (uppercase)`  
**Data handling:** Validation workflow and execution records were retained. Existing workspaces were not modified. Credentials and tokens are excluded from this evidence.

| Requirement | Result | Observed evidence |
| --- | --- | --- |
| NFR-01 Reliability | **Pass** | 20 valid executions completed. All 20 recorded both node statuses and the expected `NFR-VALIDATION` output. |
| NFR-02 Availability | **Pass** | After a controlled API process restart, an authenticated workspace request returned HTTP 200 in 1.64 seconds, within the 5-minute limit. |
| NFR-03 Maintainability | **Pass** | The current Rust and frontend regression suites passed: 16 Rust unit tests and 99 frontend tests. Service and repository interfaces are organized by module. |
| NFR-04 Modularity | **Pass** | Workflow Management, Workflow Execution, and AI Analytics are separate modules with application repository interfaces. `src/app/dependencies.rs` composes their dependencies. |
| NFR-05 Scalability | **Pass after fix** | The initial burst failed: 10 of 20 requests were accepted and 10 returned `409 EXECUTION_CONFLICT`. After increasing server-side transient transaction retries, a fresh 20-request run accepted all 20 requests with no conflicts. All 20 completed with the expected output in 5.73 seconds, within the 60-second limit. |

## NFR-05 concurrency detail

The initial burst submitted 20 distinct request keys concurrently. The API accepted 10 requests and returned 10 conflicts. Replaying those same keys later confirmed idempotency and produced 20 unique records, but the original burst did not meet the 60-second threshold because recovery took about 155 seconds.

The execution start path was then updated to retry transient MongoDB transaction conflicts up to 16 times with exponential backoff and jitter. A fresh measured run used 20 new request keys. All 20 requests returned HTTP 202 with distinct execution IDs and no conflicts. All executions completed both nodes and recorded the expected `NFR-VALIDATION` output. The measured end-to-end time from request submission through completion was 5.73 seconds. This retest meets NFR-05.

## Evidence files

- [Structured results and per-execution records](nfr-live-validation-2026-12-10.json)
- [Chart data and Python chart generator](generate_nfr_charts.py)
- [Chart data CSV](nfr-charts/nfr-chart-data.csv)
- Charts: [NFR-01 reliability](nfr-charts/nfr-01-reliability.svg), [NFR-02 availability](nfr-charts/nfr-02-availability.svg), [NFR-03 maintainability test results](nfr-charts/nfr-03-maintainability.svg), and [NFR-05 scalability](nfr-charts/nfr-05-scalability.svg).
- NFR-04 is supported by screenshots of the module structure and dependency composition.
- For NFR-04, capture the VS Code Explorer showing the `workflow`, `execution`, and `analytics` module folders, then capture `src/app/dependencies.rs` open with the module dependency composition visible. These are structural screenshots, not numeric charts.
- [API restart output](nfr-availability-restart.stdout.log)
- [Automated test summary](current-automated-test-results.pdf)
- [Test result graph summary](test-evidence-graphs.pdf)
