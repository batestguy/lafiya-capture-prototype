"""T85 operator CLI: get a frozen-model draft for one clip via Colab.

Operator-run from Windows with the pinned interpreter, e.g.:

  .venv\\Scripts\\python.exe integrations\\speech\\demo\\draft_colab.py ^
      --clip .agent\\T60-audio\\16k\\en_00.wav --language en
  .venv\\Scripts\\python.exe integrations\\speech\\demo\\draft_colab.py ^
      --clip .agent\\T60-audio\\16k\\ha_00.wav --language ha --stop

It drives the official google-colab-cli 0.8.1 in Ubuntu (WSL2 distro
"Ubuntu", persistent venv ~/t76/venv — never a /tmp venv), allocates or
reuses ONE free T4 session, uploads the clip and remote_draft.py, runs the
pinned frozen model inside the session (weights never leave Colab), and
banks the draft JSON locally under drafts/<clip>.draft.json plus the Ubuntu
scratch copy ~/t76/t85/. The local server imports that JSON; this CLI does
not talk to the server.

One session may serve several drafts sequentially; pass --stop on the last
call to stop it cleanly. If sign-in ever prompts for a paste-code, STOP:
clean up, and report the owner step. Do not improvise another draft engine.
Standard library only on this side.
"""
import argparse
import json
import subprocess
import sys
import wave
from pathlib import Path

HERE = Path(__file__).resolve().parent
REMOTE_SCRIPT = HERE / "remote_draft.py"
COLAB = "~/t76/venv/bin/colab"
REMOTE_DIR = "/content/t85"
SCRATCH = "~/t76/t85"


def run_wsl(command, check=True):
    """Run one bash command in Ubuntu via WSL; echo it first."""
    print(f"$ wsl -d Ubuntu -- bash -lc {command!r}", flush=True)
    r = subprocess.run(["wsl", "-d", "Ubuntu", "--", "bash", "-lc", command],
                       text=True, capture_output=True, encoding="utf-8", errors="replace")
    if r.stdout:
        print(r.stdout, end="" if r.stdout.endswith("\n") else "\n")
    if r.stderr:
        print(r.stderr, end="" if r.stderr.endswith("\n") else "\n", file=sys.stderr)
    if check and r.returncode != 0:
        raise SystemExit(f"command failed ({r.returncode}): {command}")
    return r


def wsl_path(windows_path):
    """D:\\Lafiya Project\\x.wav -> /mnt/d/Lafiya Project/x.wav (quoted later)."""
    p = str(Path(windows_path).resolve()).replace("\\", "/")
    drive = p[0].lower()
    return f"/mnt/{drive}" + p[2:]


def q(s):
    return "'" + str(s).replace("'", "'\\''") + "'"


def ensure_session(name):
    r = run_wsl(f"{COLAB} sessions 2>/dev/null", check=False)
    if "No active sessions" in (r.stdout or ""):
        run_wsl(f"{COLAB} new -s {q(name)} --gpu T4")
    else:
        print(f"reusing existing session(s); requested name={name}", flush=True)


def main():
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")  # Hausa hooked letters crash cp1252 consoles
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--clip", required=True, help="path to a 16 kHz wav")
    ap.add_argument("--language", required=True, choices=["en", "ha"])
    ap.add_argument("--session", default="t85")
    ap.add_argument("--out", default=None, help="draft JSON output path (default drafts/<clip>.draft.json)")
    ap.add_argument("--stop", action="store_true", help="stop the session cleanly after this draft")
    ap.add_argument("--skip-checks", action="store_true",
                    help="skip usage+sessions checks (session assumed already allocated; saves CLI calls)")
    ap.add_argument("--skip-uploads", action="store_true",
                    help="skip clip+script uploads (assumed already in the session)")
    ap.add_argument("--skip-script-upload", action="store_true",
                    help="skip only the remote-script upload (script unchanged in session)")
    args = ap.parse_args()

    clip = Path(args.clip)
    if not clip.exists():
        raise SystemExit(f"clip not found: {clip}")
    with wave.open(str(clip), "rb") as w:
        sr = w.getframerate()
    if sr != 16000:
        raise SystemExit(f"clip is {sr} Hz, not 16000 Hz; rejected, not resampled")

    out = Path(args.out) if args.out else HERE / "drafts" / f"{clip.stem}.draft.json"
    out.parent.mkdir(parents=True, exist_ok=True)

    if not args.skip_checks:
        run_wsl(f"{COLAB} usage 2>/dev/null")
        ensure_session(args.session)
    run_wsl(f"mkdir -p {SCRATCH}")  # Ubuntu scratch only; /content/t85 is created in-session by upload/remote script
    # uploads go into the existing /content root (uploading into a
    # not-yet-created subdir returned HTTP 500 in the acceptance run);
    # remote_draft.py creates /content/t85 itself when banking draft.json.
    if not args.skip_uploads:
        run_wsl(f"{COLAB} upload -s {q(args.session)} {q(wsl_path(clip))} {q('/content/' + clip.name)}")
    # `colab exec -f` reads the script LOCALLY (Ubuntu side) and sends it to
    # the kernel — stage a copy in Ubuntu scratch first (local cp, no call).
    run_wsl(f"cp {q(wsl_path(REMOTE_SCRIPT))} ~/t76/remote_draft_t85.py")
    run_wsl(
        f"{COLAB} exec -s {q(args.session)} --timeout 0 "
        f"--env T85_LANGUAGE={args.language} --env T85_CLIP_NAME={q(clip.name)} "
        f"-f ~/t76/remote_draft_t85.py"
    )
    banked = f"$HOME/t76/t85/{clip.stem}.draft.json"  # $HOME unquoted so bash expands it
    run_wsl(f"{COLAB} download -s {q(args.session)} {q(REMOTE_DIR + '/draft.json')} {banked}")
    # copy the banked JSON into this project (drive D) for the local server/test
    run_wsl(f"cp {q(banked)} {q(wsl_path(out))}")
    draft = json.loads(out.read_text(encoding="utf-8"))
    print(f"BANKED {out} model={draft.get('model_id')} revision={draft.get('revision')} chars={len(draft.get('draft') or '')}", flush=True)
    print("DRAFT:", draft.get("draft"), flush=True)

    if args.stop:
        run_wsl(f"{COLAB} stop -s {q(args.session)}")
        run_wsl(f"{COLAB} sessions 2>/dev/null")
        run_wsl(f"{COLAB} usage 2>/dev/null")


if __name__ == "__main__":
    main()
