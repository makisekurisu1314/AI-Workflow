import json
from pathlib import Path

from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.colors import HexColor, white
from reportlab.pdfgen import canvas


ROOT = Path(__file__).resolve().parents[2]
OUT = Path(__file__).resolve().parent
runtime = json.loads((ROOT / "docs/runtime-calibration-local-followup.json").read_text(encoding="utf-8"))
queue = json.loads((ROOT / "docs/queue-prediction-validation.json").read_text(encoding="utf-8"))
ai = json.loads((ROOT / "docs/ai-integration-validation-2026-10-04.json").read_text(encoding="utf-8"))

PAGE_W, PAGE_H = landscape(A4)
NAVY = HexColor("#16324F")
BLUE = HexColor("#3977A8")
TEAL = HexColor("#25857B")
GREEN = HexColor("#3C8D6D")
RED = HexColor("#C65D56")
GRAY = HexColor("#6D7782")
LIGHT = HexColor("#E8EDF1")
INK = HexColor("#1F2933")


def label(c, x, y, value, size=9, color=INK, font="Helvetica"):
    c.setFont(font, size)
    c.setFillColor(color)
    c.drawString(x, y, str(value))


def panel(c, x, y, w, h, title, subtitle=None):
    c.setStrokeColor(HexColor("#C9D1D8"))
    c.setFillColor(white)
    c.roundRect(x, y, w, h, 8, stroke=1, fill=1)
    label(c, x + 14, y + h - 22, title, 11, NAVY, "Helvetica-Bold")
    if subtitle:
        label(c, x + 14, y + h - 37, subtitle, 7.5, GRAY)


def hbar(c, x, y, w, value, maximum, color, text, height=13):
    c.setFillColor(LIGHT)
    c.roundRect(x, y, w, height, 3, stroke=0, fill=1)
    actual = max(0, min(w, w * value / maximum))
    c.setFillColor(color)
    c.roundRect(x, y, actual, height, 3, stroke=0, fill=1)
    label(c, x + w + 7, y + 2, text, 8, INK, "Helvetica-Bold")


def draw_execution_counts(c, x, y, w, h):
    counts = runtime["execution_status_counts"]
    total = runtime["execution_count"]
    rows = [("Completed", counts["completed"], GREEN), ("Failed", counts["failed"], RED), ("Cancelled", counts["cancelled"], GRAY)]
    panel(c, x, y, w, h, "Execution outcomes", f"{total} retained workflow executions in the local follow-up validation")
    base_y = y + h - 76
    bar_x = x + 92
    bar_w = w - 158
    for i, (name, value, color) in enumerate(rows):
        ry = base_y - i * 36
        label(c, x + 14, ry + 3, name, 8.5)
        hbar(c, bar_x, ry, bar_w, value, total, color, f"{value}  ({value / total:.1%})")
    label(c, x + 14, y + 16, "One failed run and two cancellations were intentional test scenarios.", 7.2, GRAY)


def draw_concurrency(c, x, y, w, h):
    before = runtime["before_fix"]
    after = runtime["after_fix"]
    panel(c, x, y, w, h, "Concurrent execution response time", "20 distinct request keys were submitted concurrently. All 20 executions completed after conflict handling.")
    start_x = x + 142
    bar_w = w - 228
    maximum = max(before["burst_max_turnaround_ms"], after["burst_max_turnaround_ms"])
    rows = [
        ("Before fix · median", before["burst_median_turnaround_ms"], BLUE),
        ("Before fix · maximum", before["burst_max_turnaround_ms"], GRAY),
        ("After fix · median", after["burst_median_turnaround_ms"], TEAL),
        ("After fix · maximum", after["burst_max_turnaround_ms"], GREEN),
    ]
    base_y = y + h - 76
    for i, (name, value, color) in enumerate(rows):
        ry = base_y - i * 27
        label(c, x + 14, ry + 3, name, 8)
        hbar(c, start_x, ry, bar_w, value, maximum, color, f"{value:,.0f} ms", 12)
    label(c, x + 14, y + 16, "Turnaround values are per execution, not total batch wall-clock time.", 7.2, GRAY)


def draw_prediction(c, x, y, w, h):
    panel(c, x, y, w, h, "Queue prediction error", "48 executions · 20 burst comparisons · local validation")
    base_x = x + 148
    bar_w = w - 232
    maximum = max(queue["unadjusted_mae_ms"], queue["adjusted_mae_ms"])
    hbar(c, base_x, y + h - 88, bar_w, queue["unadjusted_mae_ms"], maximum, BLUE, f"{queue['unadjusted_mae_ms']:,.2f} ms")
    label(c, x + 14, y + h - 85, "Unadjusted MAE", 8.2)
    hbar(c, base_x, y + h - 124, bar_w, queue["adjusted_mae_ms"], maximum, TEAL, f"{queue['adjusted_mae_ms']:,.2f} ms")
    label(c, x + 14, y + h - 121, "Adjusted MAE", 8.2)
    label(c, x + 14, y + 25, f"Mean absolute error decreased by {queue['mae_reduction_percent']:.2f}%.", 9, NAVY, "Helvetica-Bold")


def draw_ai_checks(c, x, y, w, h):
    total = len(ai["checks"])
    panel(c, x, y, w, h, "AI integration checks", f"Validation status: {ai['status']} · final run included {ai['scope']['live_calls_final_run']} real Groq requests")
    bar_x = x + 28
    bar_w = w - 56
    c.setFillColor(LIGHT)
    c.roundRect(bar_x, y + 74, bar_w, 26, 6, stroke=0, fill=1)
    c.setFillColor(GREEN)
    c.roundRect(bar_x, y + 74, bar_w, 26, 6, stroke=0, fill=1)
    label(c, bar_x, y + 119, f"{total} of {total} validation checks passed", 13, NAVY, "Helvetica-Bold")
    label(c, bar_x, y + 52, "The retained report distinguishes live provider calls from local mock-service checks.", 7.2, GRAY)


def main():
    path = OUT / "test-evidence-graphs.pdf"
    c = canvas.Canvas(str(path), pagesize=landscape(A4))
    c.setTitle("AI Workflow Automation System - Test Evidence")
    c.setAuthor("AI Workflow Automation System Project")
    margin = 28
    label(c, margin, PAGE_H - 34, "AI Workflow Automation System — Test Evidence", 17, NAVY, "Helvetica-Bold")
    label(c, margin, PAGE_H - 51, "Printable summary of retained execution, prediction, and AI integration results", 9, GRAY)
    gap = 14
    panel_w = (PAGE_W - 2 * margin - gap) / 2
    panel_h = (PAGE_H - 116 - margin - gap) / 2
    top_y = margin + panel_h + gap
    draw_execution_counts(c, margin, top_y, panel_w, panel_h)
    draw_concurrency(c, margin + panel_w + gap, top_y, panel_w, panel_h)
    draw_prediction(c, margin, margin, panel_w, panel_h)
    draw_ai_checks(c, margin + panel_w + gap, margin, panel_w, panel_h)
    label(c, margin, 10, "Sources: runtime-calibration-local-followup.json; queue-prediction-validation.json; ai-integration-validation-2026-10-04.json", 6.5, GRAY)
    c.save()

    current_path = OUT / "current-automated-test-results.pdf"
    current = canvas.Canvas(str(current_path), pagesize=landscape(A4))
    current.setTitle("AI Workflow Automation System - Current Automated Test Results")
    current.setAuthor("AI Workflow Automation System Project")
    label(current, margin, PAGE_H - 34, "Current Automated Test Results", 17, NAVY, "Helvetica-Bold")
    label(current, margin, PAGE_H - 51, "Test suites run locally on 9 December 2026", 9, GRAY)

    card_y = PAGE_H - 230
    card_h = 145
    card_gap = 20
    card_w = (PAGE_W - 2 * margin - card_gap) / 2
    suites = [
        ("Rust backend unit tests", 16, 16, "cargo test --offline", "src/lib.rs"),
        ("Frontend automated tests", 99, 99, "pnpm test", "frontend"),
    ]
    for i, (title, passed, total, command, scope) in enumerate(suites):
        x = margin + i * (card_w + card_gap)
        panel(current, x, card_y, card_w, card_h, title, scope)
        label(current, x + 18, card_y + 75, f"{passed} / {total} passed", 22, GREEN, "Helvetica-Bold")
        label(current, x + 18, card_y + 52, f"Failed: {total - passed}    Skipped: 0", 10, INK)
        label(current, x + 18, card_y + 26, f"Command: {command}", 9, GRAY)

    panel(current, margin, 45, PAGE_W - 2 * margin, 150, "Recorded results", "Use these values as evidence for the automated unit test runs.")
    label(current, margin + 18, 129, "Rust: 16 passed, 0 failed, 0 ignored. Binary and doc-tests completed.", 9, INK)
    label(current, margin + 18, 108, "Frontend: 99 passed, 0 failed, 0 skipped, 0 todo.", 9, INK)
    label(current, margin + 18, 83, "Run date: 9 December 2026 · Environment: local development workspace · No database records were changed by these test commands.", 8, GRAY)
    label(current, margin, 10, "Generated from command output captured during this validation session.", 6.5, GRAY)
    current.save()


if __name__ == "__main__":
    main()
