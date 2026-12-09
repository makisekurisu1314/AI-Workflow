import csv
import html
import json
from pathlib import Path


ROOT = Path(__file__).resolve().parent
DATA = json.loads((ROOT / "nfr-live-validation-2026-12-10.json").read_text(encoding="utf-8"))
OUT = ROOT / "nfr-charts"
OUT.mkdir(exist_ok=True)
NAVY = "#16324f"
BLUE = "#3977a8"
GREEN = "#25805d"
RED = "#b54646"
GRAY = "#66727e"
LIGHT = "#e8edf1"
INK = "#1f2933"


def esc(value):
    return html.escape(str(value), quote=True)


def text(x, y, value, size=16, color=INK, weight="normal", anchor="start"):
    return f'<text x="{x}" y="{y}" fill="{color}" font-size="{size}" font-weight="{weight}" text-anchor="{anchor}">{esc(value)}</text>'


def rect(x, y, width, height, color, radius=4):
    return f'<rect x="{x}" y="{y}" width="{width:.2f}" height="{height}" rx="{radius}" fill="{color}" />'


def line(x1, y1, x2, y2, color=LIGHT, width=1, dash=None):
    dash_attr = f' stroke-dasharray="{dash}"' if dash else ""
    return f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="{color}" stroke-width="{width}"{dash_attr} />'


def frame(title, subtitle, width=1000, height=560):
    return [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}" font-family="Arial, Helvetica, sans-serif">',
        '<rect width="100%" height="100%" fill="#ffffff" />',
        text(56, 58, title, 28, NAVY, "bold"),
        text(56, 88, subtitle, 14, GRAY),
    ]


def save(name, elements):
    elements.append("</svg>")
    (OUT / name).write_text("\n".join(elements), encoding="utf-8")


def axis(elements, x, y, width, maximum, step, suffix=""):
    for value in range(0, maximum + 1, step):
        px = x + width * value / maximum
        elements.append(line(px, y, px, y + 250, LIGHT, 1))
        elements.append(text(px, y + 275, f"{value}{suffix}", 12, GRAY, anchor="middle"))


def chart_nfr01():
    values = [
        ("Required minimum", DATA["nfr01"]["required_successes"], BLUE),
        ("Completed executions", DATA["nfr01"]["completed"], GREEN),
        ("Correct recorded outputs", DATA["nfr01"]["correct_task_outputs"], GREEN),
    ]
    e = frame("NFR-01 Reliability", "Observed workflow executions and required minimum · 20 requests", height=520)
    x, width, top = 300, 590, 165
    axis(e, x, top, width, 20, 5)
    for index, (label, value, color) in enumerate(values):
        y = top + 32 + index * 82
        e.append(text(56, y + 22, label, 16))
        e.append(rect(x, y, width, 30, LIGHT))
        e.append(rect(x, y, width * value / 20, 30, color))
        e.append(text(x + width + 18, y + 22, f"{value}/20", 16, color, "bold"))
    e.append(text(56, 477, "Result: 20/20 completed with the expected output; minimum required was 19/20.", 15, NAVY, "bold"))
    save("nfr-01-reliability.svg", e)


def chart_nfr02():
    measured = DATA["nfr02"]["recovery_time_ms"] / 1000
    limit = DATA["nfr02"]["recovery_limit_ms"] / 1000
    e = frame("NFR-02 Availability", "Measured API recovery after a controlled process restart", height=520)
    x, width, top = 250, 640, 205
    axis(e, x, top, width, int(limit), 60, "s")
    e.append(text(56, top + 22, "Observed recovery", 16))
    e.append(rect(x, top, width, 34, LIGHT))
    e.append(rect(x, top, max(5, width * measured / limit), 34, GREEN))
    e.append(text(x + 18, top + 24, f"{measured:.3f} seconds", 15, NAVY, "bold"))
    e.append(line(x + width, top - 16, x + width, top + 58, RED, 3))
    e.append(text(x + width, top - 28, f"Limit: {limit:.0f} seconds", 14, RED, "bold", "end"))
    e.append(text(56, 450, f"Authenticated API response: HTTP {DATA['nfr02']['authenticated_api_status']}", 15, NAVY, "bold"))
    save("nfr-02-availability.svg", e)


def chart_nfr03():
    suites = [
        ("Rust unit tests", DATA["nfr03"]["rust_unit_tests_passed"], DATA["nfr03"]["rust_unit_tests_failed"]),
        ("Frontend tests", DATA["nfr03"]["frontend_tests_passed"], DATA["nfr03"]["frontend_tests_failed"]),
    ]
    maximum = 100
    e = frame("NFR-03 Maintainability evidence", "Automated regression-suite results · counts are not code-coverage measures", height=520)
    x, width, top = 300, 590, 195
    axis(e, x, top, width, maximum, 20)
    for index, (label, passed, failed) in enumerate(suites):
        y = top + 35 + index * 105
        e.append(text(56, y + 22, label, 16))
        e.append(rect(x, y, width, 32, LIGHT))
        e.append(rect(x, y, width * passed / maximum, 32, GREEN))
        e.append(text(x + width + 16, y + 14, f"{passed} passed", 14, GREEN, "bold"))
        e.append(text(x + width + 16, y + 34, f"{failed} failed", 13, GRAY))
    e.append(text(56, 485, "These results support regression testing; modular boundaries still need structural screenshots.", 14, NAVY, "bold"))
    save("nfr-03-maintainability.svg", e)


def chart_nfr05():
    nfr = DATA["nfr05"]
    retest = nfr["retest"]
    baseline_seconds = nfr["completion_after_first_start_ms"] / 1000
    retest_seconds = retest["end_to_end_ms"] / 1000
    e = frame("NFR-05 Scalability", "Initial concurrency run compared with the measured retest after the conflict-retry fix", height=640)
    e.append(text(56, 145, "Time to create and complete all 20 unique runs", 17, NAVY, "bold"))
    x, width, top, maximum = 270, 480, 188, 180
    axis(e, x, top, width, maximum, 30, "s")
    for index, (label, value, color) in enumerate([
        ("Initial run + replay", baseline_seconds, RED),
        ("Retest", retest_seconds, GREEN),
    ]):
        y = top + 28 + index * 60
        e.append(text(56, y + 21, label, 15))
        e.append(rect(x, y, width, 28, LIGHT))
        e.append(rect(x, y, width * min(value, maximum) / maximum, 28, color))
        e.append(text(x + width + 14, y + 20, f"{value:.2f}s", 15, color, "bold"))
    limit_x = x + width * nfr["limit_seconds"] / maximum
    e.append(line(limit_x, top - 8, limit_x, top + 150, NAVY, 2, "6 5"))
    e.append(text(limit_x + 8, top + 150, "60s limit", 12, NAVY, "bold"))
    e.append(text(56, 400, "HTTP request outcomes", 17, NAVY, "bold"))
    bar_x, bar_width, bar_y = 270, 480, 427
    for index, (label, accepted, conflicts) in enumerate([
        ("Initial burst", nfr["first_parallel_initially_accepted"], nfr["first_parallel_conflicts"]),
        ("Retest", retest["accepted"], retest["post_conflicts"]),
    ]):
        y = bar_y + index * 65
        e.append(text(56, y + 21, label, 15))
        accepted_w = bar_width * accepted / nfr["requested"]
        e.append(rect(bar_x, y, accepted_w, 28, GREEN))
        if conflicts:
            e.append(rect(bar_x + accepted_w, y, bar_width * conflicts / nfr["requested"], 28, RED))
        e.append(text(bar_x + bar_width + 14, y + 20, f"{accepted} accepted · {conflicts} conflicts", 14, INK, "bold"))
    e.append(text(56, 592, "Initial duration includes the delayed replay; retest is a fresh burst. Both used 20 unique requests.", 13, GRAY))
    save("nfr-05-scalability.svg", e)


def write_csv():
    nfr01 = DATA["nfr01"]
    nfr02 = DATA["nfr02"]
    nfr03 = DATA["nfr03"]
    nfr05 = DATA["nfr05"]
    rows = [
        ("NFR-01", "Required minimum", nfr01["required_successes"], "executions", "20 requested"),
        ("NFR-01", "Completed", nfr01["completed"], "executions", "out of 20"),
        ("NFR-01", "Correct recorded outputs", nfr01["correct_task_outputs"], "executions", "out of 20"),
        ("NFR-02", "API recovery", nfr02["recovery_time_ms"] / 1000, "seconds", "after controlled API restart"),
        ("NFR-02", "Recovery limit", nfr02["recovery_limit_ms"] / 1000, "seconds", "five-minute requirement"),
        ("NFR-03", "Rust unit tests passed", nfr03["rust_unit_tests_passed"], "tests", f"{nfr03['rust_unit_tests_failed']} failed"),
        ("NFR-03", "Frontend tests passed", nfr03["frontend_tests_passed"], "tests", f"{nfr03['frontend_tests_failed']} failed"),
        ("NFR-05", "Initial burst accepted", nfr05["first_parallel_initially_accepted"], "requests", "20-request initial burst"),
        ("NFR-05", "Initial burst conflicts", nfr05["first_parallel_conflicts"], "requests", "20-request initial burst"),
        ("NFR-05", "Initial completion after replay", nfr05["completion_after_first_start_ms"] / 1000, "seconds", "not the original burst response time; includes delayed replay"),
        ("NFR-05", "Retest accepted", nfr05["retest"]["accepted"], "requests", "20-request fresh burst"),
        ("NFR-05", "Retest conflicts", nfr05["retest"]["post_conflicts"], "requests", "20-request fresh burst"),
        ("NFR-05", "Retest end-to-end completion", nfr05["retest"]["end_to_end_ms"] / 1000, "seconds", "request submission through all runs completed"),
        ("NFR-05", "Completion limit", nfr05["limit_seconds"], "seconds", "requirement"),
    ]
    with (OUT / "nfr-chart-data.csv").open("w", newline="", encoding="utf-8-sig") as stream:
        writer = csv.writer(stream)
        writer.writerow(("requirement_id", "metric", "value", "unit", "context"))
        writer.writerows(rows)


def main():
    chart_nfr01()
    chart_nfr02()
    chart_nfr03()
    chart_nfr05()
    write_csv()


if __name__ == "__main__":
    main()
