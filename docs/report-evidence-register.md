# Report Evidence Register

This register maps the Chapter 1 project objectives and Chapter 3 non-functional requirements to evidence already available in the project. Use the evidence IDs when referring to screenshots, test records, and implementation documents in the report appendix.

## Project Objectives

| Evidence ID | Objective | Evidence available | Evidence to include in the report appendix |
| --- | --- | --- | --- |
| EV-01 | Centralised Workflow Management Platform | The passed workflow creation system test, `TC-ST-WM-01`. Workflow definitions, node configuration, publication, and transfer are described in [workflows.md](workflows.md), [workflow-versions.md](workflow-versions.md), and [workflow-transfer.md](workflow-transfer.md). | Screenshot of the workspace workflow list and an opened workflow canvas showing configured nodes and connections. Include the completed test case with actual result and Pass status. |
| EV-02 | Visual Workflow Monitoring Interface | [runtime-calibration-2026-09-23.md](runtime-calibration-2026-09-23.md) records 33 executions, 125 assertions, branch results, and execution timing. [runtime-calibration-local-followup.md](runtime-calibration-local-followup.md) records published execution results and further runtime checks. | Screenshot of execution details showing overall status, node progress, node results, and errors or completion details. Include the corresponding completed system test result. |
| EV-03 | Task Assignment and Tracking Mechanism | [tasks.md](tasks.md) documents task assignment, execution, submission, review, reassignment, due dates, priority, and attachments. [runtime-calibration-local-followup.md](runtime-calibration-local-followup.md) records task execution, submission, review, and permission checks. | Screenshots showing task assignment, the assignee's task view and submission, and the review result. Include the completed task test results. |
| EV-04 | AI-Driven Analytics and Optimisation Module | [analytics.md](analytics.md) documents statistics, trends, node performance, reports, and recommendations. [ai-integration-validation-2026-10-04.md](ai-integration-validation-2026-10-04.md) records 19 passed AI integration checks, including AI-backed workflow execution. | Screenshot of the analytics view with its selected workflow and date range, showing statistics, trends, node performance, and recommendations. Include a sample exported report if available. |

## Non-Functional Requirements

| Evidence ID | Requirement | Evidence available | Evidence to include in the report appendix |
| --- | --- | --- | --- |
| EV-05 | Modularity | [architecture.md](architecture.md) documents the business modules, layer responsibilities, and dependency boundaries. | Screenshot of the `src/modules` structure and the architecture diagram or module-boundary description. |
| EV-06 | Maintainability | The modular structure is documented in [architecture.md](architecture.md). Current automated checks include 16 passing Rust unit tests and 99 passing frontend tests. | Include the change summary for one module and the corresponding successful regression-test output. The printable summary is available in [current-automated-test-results.pdf](evidence/current-automated-test-results.pdf), with raw totals in [current-automated-test-results.csv](evidence/current-automated-test-results.csv). |
| EV-07 | Scalability | [runtime-calibration-local-followup.md](runtime-calibration-local-followup.md) records 20 distinct concurrent execution requests completing, same-key idempotency checks, and post-fix execution timings. | Include the run summary with request count, start/end time, response outcomes, execution IDs, and the final record count showing no lost or duplicated executions. |

## Existing Validation Records

- [AI integration validation](ai-integration-validation-2026-10-04.md): 19 validation groups passed. The report distinguishes real Groq requests from requests handled by a local mock provider.
- [Runtime calibration](runtime-calibration-2026-09-23.md): 33 retained executions and 125 assertions, including successful and expected-failure paths.
- [Runtime follow-up validation](runtime-calibration-local-followup.md): concurrent executions, published execution, task submission and review, and 204 recorded assertions.
- [Queue prediction validation](queue-prediction-validation.json): 48 execution records and 20 burst comparisons.
- [Current automated test summary](evidence/current-automated-test-results.pdf): 16 Rust backend unit tests and 99 frontend automated tests passed on 9 December 2026.
- [Printable validation graphs](evidence/test-evidence-graphs.pdf): execution outcomes, concurrent execution timings, queue prediction error, and AI integration checks from retained validation records.
- [Live NFR chart data](evidence/nfr-charts/nfr-chart-data.csv): measured values for NFR-01, NFR-02, NFR-03, and NFR-05, with the [Python generator](evidence/generate_nfr_charts.py), [NFR-01 chart](evidence/nfr-charts/nfr-01-reliability.svg), [NFR-02 chart](evidence/nfr-charts/nfr-02-availability.svg), [NFR-03 chart](evidence/nfr-charts/nfr-03-maintainability.svg), and [NFR-05 chart](evidence/nfr-charts/nfr-05-scalability.svg). NFR-04 uses module-structure screenshots.
- [Live NFR validation details](evidence/nfr-live-validation-2026-12-10.md): concise results, method, and links to retained per-execution records.
- [Live NFR data](evidence/nfr-live-validation-2026-12-10.json): sanitized execution IDs, node outcomes, restart timing, and concurrency counts. No credentials or access tokens are included.

## Screenshot and Test Record Naming

Use stable names that match the evidence IDs, for example:

- `EV-01_Workflow-Management.png`
- `EV-02_Execution-Monitoring.png`
- `EV-03_Task-Assignment-and-Review.png`
- `EV-04_Analytics-Report.png`
- `EV-05_Module-Structure.png`
- `EV-06_Regression-Test-Results.png`
- `EV-07_Concurrent-Execution-Results.png`

For each test record, retain the test case ID, input, expected result, actual result, Pass status, and execution date. Do not include passwords, access tokens, cookies, API keys, or private connection strings in screenshots or exported records.
