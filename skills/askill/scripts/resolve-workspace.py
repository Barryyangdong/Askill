"""Verify or install the exact Askill workspace paired with this WorkBuddy upload."""
import argparse
import gzip
import hashlib
import json
import os
from pathlib import Path, PureWindowsPath
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import urllib.request
from zipfile import BadZipFile, ZipFile
from zlib import error as ZlibError


SKILL = Path(__file__).resolve().parents[1]
MANIFEST = "source-manifest.json"
# A newer WorkBuddy upload can accompany an otherwise identical full release checkout.
CHECKOUT_PACKAGING = {
    "AGENTS.md", "README.md", "README_en.md", "skills/askill/workbuddy-metadata.json",
    "skills/askill/scripts/package-workbuddy.py", "skills/askill/scripts/test_package_workbuddy.py",
    ".github/workflows/cross-platform.yml", ".gitignore",
}


class WorkspaceMismatch(ValueError):
    pass


class ProxyDown(WorkspaceMismatch):
    """Git is set to use a proxy on this computer that is not running, so GitHub cannot be reached."""


def verify_project(repo, manifest, checkout=False):
    if not repo.is_dir():
        raise WorkspaceMismatch(f"Project directory missing: {repo}")
    if checkout:
        data = json.loads(manifest)
        data["files"] = {n: h for n, h in data["files"].items()
                         if n not in CHECKOUT_PACKAGING and not n.startswith(("desktop/test/", "orchestrator/test/"))
                         and not (n.startswith("skills/askill/scripts/") and n.endswith(".test.mjs"))}
        manifest = json.dumps(data).encode()
    with tempfile.TemporaryDirectory() as reference:
        (Path(reference) / MANIFEST).write_bytes(manifest)
        result = subprocess.run(
            ["node", str(SKILL / "scripts/verify-source.mjs"), "--repo", str(repo),
             "--against", reference],
            capture_output=True, encoding="utf-8",
        )
    if result.returncode:
        raise WorkspaceMismatch(result.stderr.strip() or "Source verification failed")
    if json.loads(result.stdout).get("verified") is not True:
        raise WorkspaceMismatch("Source verification was incomplete")


OFFICIAL_REPO = "https://github.com/Barryyangdong/Askill.git"
COMMIT_API = "https://api.github.com/repos/Barryyangdong/Askill/commits/"
# Download mirrors for mainland China, tried only after GitHub itself fails. A mirror only carries bytes:
# a clone must land on the pinned commit and match every pinned file hash, an update must match the
# commit GitHub's API reports for the tag. Anything else is discarded.
MIRRORS = ("https://ghfast.top/", "https://gh-proxy.com/")
# Oldest release the skill still reuses in place: it has one-click update, so the next step brings it current.
UPDATABLE_FLOOR = "2.2.0"


def parse_version(text):
    parts = text.lstrip("v").split(".")
    if len(parts) != 3 or not all(p.isdigit() for p in parts):
        return None
    return tuple(int(p) for p in parts)


def git(repo, *args, timeout=120):
    try:
        result = subprocess.run(["git", *args], cwd=repo, capture_output=True, encoding="utf-8",
                                env={**os.environ, "GIT_TERMINAL_PROMPT": "0"}, timeout=timeout)
    except subprocess.TimeoutExpired:
        return 124, ""
    return result.returncode, result.stdout


# An empty http.proxy turns the proxy off for one command without touching the user's settings.
NO_PROXY = ("-c", "http.proxy=", "-c", "https.proxy=")


def official_commit(tag, opener=None):
    """The commit GitHub's API reports for a release tag; None when it cannot be reached or read."""
    request = urllib.request.Request(COMMIT_API + tag, headers={
        "Accept": "application/vnd.github.sha", "User-Agent": "askill-skill"})
    try:
        with (opener or urllib.request.urlopen)(request, timeout=20) as response:
            sha = response.read().decode("ascii", "replace").strip()
    except (OSError, ValueError):
        return None
    return sha if re.fullmatch(r"[0-9a-f]{40,64}", sha) else None


def port_open(host, port):
    try:
        with socket.create_connection((host, port), timeout=1.5):
            return True
    except OSError:
        return False


def dead_git_proxy(repo, env=None, probe=port_open):
    """The proxy Git uses for GitHub when it points at this computer and nothing listens there; else None.

    Typical case: a proxy app was written into the global Git settings and later quit.
    Only loopback addresses are judged, so a slow network is never mistaken for a stopped proxy.
    """
    env = os.environ if env is None else env
    _, configured = git(repo, "config", "--get-urlmatch", "http.proxy", OFFICIAL_REPO)
    configured = configured.strip()
    from_env = next((k for k in ("https_proxy", "HTTPS_PROXY", "all_proxy", "ALL_PROXY") if env.get(k, "").strip()), None)
    proxy = configured or (env[from_env].strip() if from_env else "")
    if not proxy:
        return None
    match = re.match(r"^(?:[a-z][a-z0-9+.-]*://)?(?:[^@/]*@)?(\[[^\]]+\]|[^:/]+):(\d+)", proxy, re.I)
    if not match:
        return None
    host = match.group(1).strip("[]")
    if not (host in ("localhost", "::1") or host.startswith("127.")) or probe(host, int(match.group(2))):
        return None
    return {"proxy": proxy, "source": "git setting http.proxy" if configured else f"environment variable {from_env}"}


def verify_release_checkout(repo, pin, remote=OFFICIAL_REPO, api=official_commit):
    """A clean Git checkout sitting exactly on an official release tag that can still update itself.

    One-click updates move a checkout to the newest release; the skill accepts it without a new upload,
    and an older release is reused in place so the update step can bring it current instead of a reinstall.
    The official repository is the trust anchor: the tag must point at the checked-out commit there.
    When Git cannot reach GitHub, GitHub's API vouches for the tag of the version the checkout declares.
    """
    code, top = git(repo, "rev-parse", "--show-toplevel")
    if code or Path(top.strip()).resolve() != repo.resolve():
        raise WorkspaceMismatch("Not a Git checkout of the project")
    code, dirty = git(repo, "status", "--porcelain", "--untracked-files=no")
    if code or dirty.strip():
        raise WorkspaceMismatch("The checkout has local changes")
    code, head = git(repo, "rev-parse", "HEAD")
    if code:
        raise WorkspaceMismatch("Cannot read the checked-out commit")
    head = head.strip()
    minimum = min(filter(None, (parse_version(pin["version"]), parse_version(UPDATABLE_FLOOR))), default=None)
    floor_text = ".".join(map(str, minimum)) if minimum else pin["version"]
    code, refs = git(repo, "ls-remote", "--tags", remote)
    dead = None
    if code:
        dead = dead_git_proxy(repo)
        if dead:
            code, refs = git(repo, *NO_PROXY, "ls-remote", "--tags", remote)
    if code:
        # Git cannot reach GitHub: ask GitHub's API about the tag of the version this checkout declares.
        try:
            declared = json.loads((repo / "orchestrator/package.json").read_text(encoding="utf-8"))["version"]
        except (OSError, ValueError, KeyError, TypeError):
            declared = ""
        version = parse_version(str(declared))
        if version and minimum and version >= minimum and api("v" + declared) == head:
            return declared
        if dead:
            raise ProxyDown(
                f"Cannot reach the official repository to confirm the release: Git uses the proxy {dead['proxy']} "
                f"({dead['source']}) but nothing is running there. Start that proxy app, or remove the proxy "
                "setting with the user's consent, then retry. The project was not changed.")
        raise WorkspaceMismatch("Cannot reach the official repository to confirm the release")
    best = None
    for line in refs.splitlines():
        sha, _, ref = line.partition("\t")
        name = ref.removeprefix("refs/tags/").removesuffix("^{}")
        version = parse_version(name)
        if sha == head and version and minimum and version >= minimum and (best is None or version > best):
            best = version
    if best is None:
        raise WorkspaceMismatch(f"The checkout is not an official release at or after {floor_text}")
    return ".".join(map(str, best))


# Files a bundle may lack or ship in another form: tests and repository automation may be absent,
# packaging notes may differ. Everything else must match the official release byte for byte.
OPTIONAL_PREFIXES = ("desktop/test/", "orchestrator/test/", ".github/", "assets/askill/")
PACKAGING_NOTES = CHECKOUT_PACKAGING | {"CHANGELOG.md", "skills/askill/SKILL.md"}


def blob_matches(content, sha):
    """Same Git object as the official file, as is or with CRLF line ends folded (Windows scripts)."""
    def blob(data):
        return hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest()
    return blob(content) == sha or (b"\r\n" in content and blob(content.replace(b"\r\n", b"\n")) == sha)


def official_tree(commit, opener=None):
    """Path -> Git object id of every file in an official commit, from GitHub's API; None when unavailable."""
    request = urllib.request.Request(
        COMMIT_API.replace("/commits/", "/git/trees/") + commit + "?recursive=1",
        headers={"Accept": "application/vnd.github+json", "User-Agent": "askill-skill"})
    try:
        with (opener or urllib.request.urlopen)(request, timeout=30) as response:
            body = json.loads(response.read())
    except (OSError, ValueError):
        return None
    if not isinstance(body, dict) or body.get("truncated") or not isinstance(body.get("tree"), list):
        return None
    return {e["path"]: e["sha"] for e in body["tree"] if e.get("type") == "blob"}


def verify_release_files(repo, pin, commit_api=official_commit, tree_api=official_tree):
    """A workspace without Git (unpacked bundle, possibly updated file by file in the workbench) whose
    program files match, one by one, the official release it declares in orchestrator/package.json."""
    try:
        declared = json.loads((repo / "orchestrator/package.json").read_text(encoding="utf-8"))["version"]
    except (OSError, ValueError, KeyError, TypeError):
        raise WorkspaceMismatch("Cannot read the workspace version")
    minimum = min(filter(None, (parse_version(pin["version"]), parse_version(UPDATABLE_FLOOR))), default=None)
    version = parse_version(str(declared))
    if not version or not minimum or version < minimum:
        raise WorkspaceMismatch(f"Workspace {declared} is older than the oldest release that can update itself")
    commit = commit_api("v" + declared)
    tree = tree_api(commit) if commit else None
    if not tree:
        raise WorkspaceMismatch("Cannot reach GitHub's API to confirm the release files")
    for name, sha in tree.items():
        if name.startswith(OPTIONAL_PREFIXES) or name in PACKAGING_NOTES:
            continue
        target = repo / name
        if not target.is_file() or target.is_symlink() or not blob_matches(target.read_bytes(), sha):
            raise WorkspaceMismatch(f"Workspace file differs from the official {declared}: {name}")
    return declared


def release_result(repo, release, pin, how):
    result = {"verified": True, "action": "reused", "repo": str(repo), "version": release, "verified_files": how}
    if parse_version(release) < parse_version(pin["version"]):
        # Reused so the update step can move it forward in place.
        result["outdated"] = True
    return result


def clone_workspace(destination, pin, remote=OFFICIAL_REPO, mirrors=MIRRORS, mirror_url=None, manifest=None):
    """Download the exact public workspace this skill was built against into a new directory.

    Fetches only the pinned commit (small enough for slow links). Tries GitHub, then GitHub without a
    proxy that is configured but not running, then the mirrors. Whatever the source, the result must sit
    on the pinned commit and match every pinned file hash, or the directory is removed.
    """
    commit = pin.get("commit")
    if not commit or not re.fullmatch(r"[0-9a-f]{40,64}", commit):
        raise WorkspaceMismatch("This skill upload does not pin a commit; clone the repository and verify it with --repo")
    if destination.exists() or destination.is_symlink():
        raise ValueError(f"Choose a new installation directory: {destination}")
    manifest = manifest if manifest is not None else git_manifest(pin)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".askill-", dir=destination.parent) as temp:
        staged = Path(temp) / "Askill"
        staged.mkdir()
        code, _ = git(staged, "init", "-q")
        if code:
            raise OSError("git init failed")
        dead = dead_git_proxy(staged)
        bypass: tuple[str, ...] = NO_PROXY if dead else ()
        sources: list[tuple[str, str, tuple[str, ...]]] = [("github", remote, ())]
        if dead:
            sources.append(("github-direct", remote, bypass))
        sources += [("mirror:" + prefix.split("//", 1)[-1].strip("/"),
                     mirror_url(prefix) if mirror_url else prefix + OFFICIAL_REPO, bypass) for prefix in mirrors]
        used = None
        for name, url, extra in sources:
            code, _ = git(staged, *extra, "fetch", "--quiet", "--depth", "1", url, commit, timeout=600)
            if code == 0:
                git(staged, "checkout", "--quiet", "--detach", "FETCH_HEAD")
                _, head = git(staged, "rev-parse", "HEAD")
                if head.strip() == commit:
                    used = name
                    break
        if not used:
            if dead:
                raise ProxyDown(f"Could not download the workspace: Git uses the proxy {dead['proxy']} ({dead['source']}) "
                                "but nothing is running there, and GitHub without it and the mirrors also failed.")
            raise WorkspaceMismatch("Could not download the workspace from GitHub or the mirrors")
        # Later updates fetch from the official address, never from where this copy happened to come from.
        git(staged, "remote", "add", "origin", remote)
        verify_project(staged, manifest)
        staged.replace(destination)
    return {"verified": True, "action": "cloned", "repo": str(destination), "version": pin["version"],
            "verified_files": "git-workspace", "source": used}


def check_manifest(manifest, pin):
    if hashlib.sha256(manifest).hexdigest() != pin["manifest_sha256"]:
        raise WorkspaceMismatch(f"Workspace manifest does not match Askill {pin['version']}")


def git_manifest(pin):
    content = (SKILL / "references/git-workspace.json").read_bytes()
    if hashlib.sha256(content).hexdigest() != pin["git_manifest_sha256"]:
        raise WorkspaceMismatch("Git checkout manifest does not match the uploaded skill")
    return content


def verify_updated_full_checkout(repo, original, public):
    # Check the published application code and the data hashes from the original local ZIP.
    combined = json.loads(original)
    public_files = json.loads(public)["files"]
    for name, digest in public_files.items():
        if name.startswith("knowledge/mentors/"):
            continue
        if name in combined["files"] or name.startswith(("desktop/src/", "orchestrator/src/")):
            combined["files"][name] = digest
    verify_project(repo, json.dumps(combined).encode(), checkout=True)


def unpack(archive, manifest, destination):
    if destination.exists() or destination.is_symlink():
        raise ValueError(f"Choose a new installation directory: {destination}")
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".askill-", dir=destination.parent) as temp:
        staged = Path(temp) / "Askill"
        staged.mkdir()
        for name in json.loads(manifest)["files"]:
            parts = name.split("/")
            if ("\\" in name or ":" in name or any(not p or p in (".", "..")
                    or p.endswith((" ", ".")) or PureWindowsPath(p).is_reserved() for p in parts)):
                raise ValueError(f"Invalid archive path: {name}")
            entry = archive.getinfo("Askill/" + name)
            target = staged.joinpath(*parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(entry) as source, target.open("xb") as output:
                shutil.copyfileobj(source, output)
            if os.name != "nt" and (entry.external_attr >> 16) & 0o111:
                target.chmod(0o755)
        (staged / MANIFEST).write_bytes(manifest)
        verify_project(staged, manifest)
        if os.name == "nt":
            # Windows rename already refuses any existing target.
            staged.rename(destination)
        else:
            # Reserve the destination exclusively, then atomically replace our empty directory.
            destination.mkdir()
            try:
                staged.replace(destination)
            except OSError:
                destination.rmdir()
                raise


def resolve(repo, companion, destination):
    pin = json.loads((SKILL / "references/workspace.json").read_bytes())
    if repo:
        repo = repo.resolve()
    if destination:
        # Resolve only the parent so a dangling destination symlink is still detected.
        destination = destination.parent.resolve() / destination.name
    if not companion:
        embedded = SKILL / "references" / (MANIFEST + ".gz")
        if repo and (repo / MANIFEST).is_file():
            manifest = (repo / MANIFEST).read_bytes()
            checkout = False
            if hashlib.sha256(manifest).hexdigest() != pin["manifest_sha256"]:
                # A bundle of another release: accept it when its files are an official release.
                try:
                    return release_result(repo, verify_release_files(repo, pin), pin, "release-files")
                except (WorkspaceMismatch, OSError):
                    pass
        elif repo:
            if "git_manifest_sha256" in pin:
                public_manifest = git_manifest(pin)
                try:
                    verify_project(repo, public_manifest)
                except WorkspaceMismatch as error:
                    # Updated in place to a newer official release (one-click update in the workbench).
                    proxy_down = None
                    try:
                        release = verify_release_checkout(repo, pin)
                    except ProxyDown as down:
                        # The checkout may be a fine release; the stopped proxy is the reason it can't be confirmed.
                        release, proxy_down = None, down
                    except (WorkspaceMismatch, OSError, subprocess.TimeoutExpired):
                        release = None
                    if release:
                        return release_result(repo, release, pin, "release-tag")
                    # No Git: an unpacked bundle, possibly updated file by file in the workbench.
                    if not (repo / ".git").exists():
                        try:
                            return release_result(repo, verify_release_files(repo, pin), pin, "release-files")
                        except (WorkspaceMismatch, OSError):
                            pass
                    # A full local checkout can contain the original version of the companion files.
                    if not (repo / "desktop/public/mentor-archives").is_dir():
                        if proxy_down:
                            raise proxy_down from error
                        raise
                    if not embedded.is_file():
                        raise WorkspaceMismatch(f"{error}; for a full local checkout provide {pin['archive']} with --archive") from error
                else:
                    return {"verified": True, "action": "reused", "repo": str(repo),
                            "version": pin["version"], "verified_files": "git-workspace"}
            if not embedded.is_file():
                raise WorkspaceMismatch(f"Provide the companion archive {pin['archive']} with --archive")
            try:
                manifest = gzip.decompress(embedded.read_bytes())
            except (gzip.BadGzipFile, EOFError, ZlibError) as exc:
                raise WorkspaceMismatch("Invalid compressed workspace manifest in the uploaded skill") from exc
            checkout = True
        else:
            raise WorkspaceMismatch(f"Provide the companion archive {pin['archive']} with --archive")
        check_manifest(manifest, pin)
        verify_project(repo, manifest, checkout=checkout)
        return {"verified": True, "action": "reused", "repo": str(repo), "version": pin["version"]}

    with companion.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != pin["sha256"]:
            raise WorkspaceMismatch(f"Archive SHA-256 does not match {pin['archive']}")
        with ZipFile(stream) as archive:
            manifest = archive.read("Askill/" + MANIFEST)
            check_manifest(manifest, pin)
            if repo:
                try:
                    existing = repo / MANIFEST
                    if existing.is_file():
                        check_manifest(existing.read_bytes(), pin)
                    try:
                        verify_project(repo, manifest, checkout=not existing.is_file())
                    except WorkspaceMismatch:
                        if existing.is_file() or "git_manifest_sha256" not in pin:
                            raise
                        verify_updated_full_checkout(repo, manifest, git_manifest(pin))
                    return {"verified": True, "action": "reused", "repo": str(repo), "version": pin["version"]}
                except WorkspaceMismatch:
                    if not destination:
                        raise
            if not destination:
                raise ValueError("Provide --repo or a new --destination directory")
            unpack(archive, manifest, destination)
    return {"verified": True, "action": "installed", "repo": str(destination), "version": pin["version"]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, help="Existing workspace to verify and reuse")
    parser.add_argument("--archive", type=Path, help="Paired complete workspace ZIP")
    parser.add_argument("--destination", type=Path, help="New installation path for the verified ZIP or clone")
    parser.add_argument("--clone", action="store_true",
                        help="Download the pinned public workspace into --destination (GitHub, then mirrors)")
    args = parser.parse_args()
    try:
        if args.clone:
            if not args.destination or args.repo or args.archive:
                raise ValueError("--clone needs only --destination")
            pin = json.loads((SKILL / "references/workspace.json").read_bytes())
            destination = args.destination.parent.resolve() / args.destination.name
            print(json.dumps(clone_workspace(destination, pin)))
            sys.exit(0)
        print(json.dumps(resolve(args.repo, args.archive, args.destination)))
    except (OSError, ValueError, KeyError, BadZipFile) as error:
        print(json.dumps({"verified": False, "error": str(error)}), file=sys.stderr)
        sys.exit(1)
