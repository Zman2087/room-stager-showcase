#!/usr/bin/env bash
# Security scan for any repo: secrets, SAST, dependency CVEs, container/IaC misconfig.
# Uses local binaries when present, otherwise Docker images, otherwise skips that layer (and says so).
#
#   bash security-scan.sh [repo-dir]            # IMAGE=name:tag also scans a built image
#   STRICT=1 bash security-scan.sh              # treat skipped layers as failures (CI)
#
# Exit 1 on any HIGH/CRITICAL finding (or skipped layer with STRICT=1).
set -uo pipefail
REPO="$(cd "${1:-.}" && pwd)"
FAIL=0; SKIPPED=()
have() { command -v "$1" >/dev/null 2>&1; }
docker_ok() { have docker && docker info >/dev/null 2>&1; }
# run_tool <binary> <docker-image> <args...>   (args use /src for the repo path)
run_tool() {
  local bin="$1" img="$2"; shift 2
  if have "$bin"; then "$bin" "${@//\/src/$REPO}"
  elif docker_ok; then docker run --rm -v "$REPO:/src" -w /src "$img" "$@"
  else return 127; fi
}
section() { printf '\n== %s\n' "$1"; }
result() { # <name> <exit>
  case "$2" in
    0) echo "   ok: $1" ;;
    127) echo "   SKIPPED: $1 (install it or start Docker)"; SKIPPED+=("$1") ;;
    *) echo "   FINDINGS: $1"; FAIL=1 ;;
  esac
}
has() { compgen -G "$REPO/$1" >/dev/null || find "$REPO" -name "$1" -not -path '*/node_modules/*' -not -path '*/.git/*' -print -quit | grep -q .; }

section "Secrets (gitleaks)"
run_tool gitleaks zricethezav/gitleaks:latest detect --source /src --redact --no-banner -v; result gitleaks $?

section "SAST (semgrep)"
if have semgrep; then semgrep scan --config p/default --error --quiet "$REPO"; result semgrep $?
elif docker_ok; then docker run --rm -v "$REPO:/src" -w /src semgrep/semgrep:latest semgrep scan --config p/default --error --quiet /src; result semgrep $?
else result semgrep 127; fi

section "Dependencies (osv-scanner)"
run_tool osv-scanner ghcr.io/google/osv-scanner:latest scan source -r /src; result osv-scanner $?

if has go.mod; then
  section "Go (govulncheck, gosec)"
  GV=0; GS=0; GOMODS="$(cd "$REPO" && find . -name go.mod -not -path '*/vendor/*' -not -path '*/node_modules/*' -not -path '*/.git/*' | sort)"
  if ! have go && ! have govulncheck; then result govulncheck 127; result gosec 127; else
    for m in $GOMODS; do d="$REPO/$(dirname "$m")"; echo "   module: $(dirname "$m")"
      if have govulncheck; then (cd "$d" && govulncheck ./...) || GV=1; else (cd "$d" && go run golang.org/x/vuln/cmd/govulncheck@latest ./...) || GV=1; fi
      if have gosec; then (cd "$d" && gosec -quiet -severity medium ./...) || GS=1; else (cd "$d" && go run github.com/securego/gosec/v2/cmd/gosec@latest -quiet -severity medium ./...) || GS=1; fi
    done
    result govulncheck $GV; result gosec $GS
  fi
fi

if has pyproject.toml || has requirements.txt; then
  section "Python (pip-audit, bandit)"
  if have uv; then
    REQ="$(mktemp)"
    if [ -f "$REPO/uv.lock" ]; then (cd "$REPO" && uv export --frozen --no-dev --no-hashes --no-emit-project -q > "$REQ"); else cp "$REPO/requirements.txt" "$REQ" 2>/dev/null; fi
    uvx pip-audit --strict -r "$REQ"; result pip-audit $?; rm -f "$REQ"
    (cd "$REPO" && uvx bandit -q -r . -x ./.venv,./tests,./node_modules -ll); result bandit $?
  elif have pip-audit; then (cd "$REPO" && pip-audit); result pip-audit $?
  else result pip-audit 127; fi
fi

if has package-lock.json; then
  section "Node (npm audit)"
  if have npm; then NA=0
    for l in $(cd "$REPO" && find . -name package-lock.json -not -path '*/node_modules/*' -not -path '*/.git/*' | sort); do
      echo "   lockfile: $l"; (cd "$REPO/$(dirname "$l")" && npm audit --omit=dev --audit-level=high) || NA=1; done
    result "npm audit" $NA
  else result "npm audit" 127; fi
fi

if has pom.xml; then
  section "Java (OSV covers pom.xml; SpotBugs/find-sec-bugs via Maven profile)"
  JDK=0; java -version >/dev/null 2>&1 && JDK=1   # macOS ships a /usr/bin/java stub without a JDK
  if [ -x "$REPO/mvnw" ] && { [ $JDK = 1 ] || docker_ok; }; then
    if [ $JDK = 1 ]; then (cd "$REPO" && ./mvnw -q -Psecurity verify -DskipTests); else docker run --rm -v "$REPO:/src" -w /src maven:3-eclipse-temurin-25 mvn -q -Psecurity verify -DskipTests; fi
    result spotbugs $?
  else result spotbugs 127; fi
fi

if has Dockerfile || has '*.tf' || has compose.yaml; then
  section "Containers / IaC (trivy config)"
  run_tool trivy aquasec/trivy:latest config --severity HIGH,CRITICAL --exit-code 1 /src; result "trivy config" $?
fi
if [ -n "${IMAGE:-}" ]; then
  section "Image $IMAGE (trivy image)"
  if have trivy; then trivy image --severity HIGH,CRITICAL --exit-code 1 --ignore-unfixed "$IMAGE"; result "trivy image" $?
  elif docker_ok; then docker run --rm -v /var/run/docker.sock:/var/run/docker.sock aquasec/trivy:latest image --severity HIGH,CRITICAL --exit-code 1 --ignore-unfixed "$IMAGE"; result "trivy image" $?
  else result "trivy image" 127; fi
fi

echo
if [ ${#SKIPPED[@]} -gt 0 ]; then echo "Skipped: ${SKIPPED[*]}"; [ "${STRICT:-0}" = 1 ] && FAIL=1; fi
[ $FAIL = 0 ] && echo "security-scan: PASS" || echo "security-scan: FAIL"
exit $FAIL
