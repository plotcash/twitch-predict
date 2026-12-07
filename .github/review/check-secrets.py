"""Exit 1 if a review mentions a credential stored on the runner.

The agents can read the runner user's home, and a prompt injection in a PR could ask them to quote it. The review
is published, so it must not contain any token from the files that hold the CLIs' and the runner's credentials.
"""
import pathlib
import re
import sys

HOME = pathlib.Path.home()
SOURCES = [
    HOME / ".codex/auth.json",
    HOME / ".gemini/antigravity-cli/antigravity-oauth-token",
    *(HOME / "actions-runner").glob(".credentials*"),
    HOME / "actions-runner/.runner",
]
TOKEN = re.compile(r"[A-Za-z0-9_\-./+=]{24,}")

review = pathlib.Path(sys.argv[1]).read_text(errors="replace")
secrets = {token for path in SOURCES if path.is_file() for token in TOKEN.findall(path.read_text(errors="replace"))}
# A long fragment of a token counts too, in case the agent cut or wrapped it.
leaked = any(secret[i:i + 24] in review for secret in secrets for i in range(0, len(secret) - 23, 12))
if leaked:
    print("::error::The review quotes a credential stored on the runner; it was not published.")
    sys.exit(1)
