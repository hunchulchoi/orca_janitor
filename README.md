# orca-janitor

Orca worktree용 의존성 캐시 설치 + 안전한 worktree 정리. Python 표준 라이브러리만 사용.

## Orca plugin

이 폴더는 Orca plugin(`worktree-janitor`)이기도 하다. CLI를 그대로 호출한다.

```sh
orca plugin install hunchulchoi/orca_janitor                          # 요청 권한과 fingerprint 확인
orca plugin install hunchulchoi/orca_janitor --approve <fingerprint>
```

Python 3.9+, Git 2.38+ 필요 (macOS에서 확인). `gh`에 로그인되어 있으면 merge된 PR도 확인한다.
개발할 때는 `orca plugin dev load .`을 쓴다.

- 사이드바 패널: worktree별 디스크 사용량, 검사, 확인 후 정리, 골라서 삭제, 매일 자동 정리 스위치
- PC 자동 선택: 보고 있는 workspace가 있는 PC의 결과를 보여준다 (아래 참고)
- 상태 표시줄: 이 PC의 정리 대상 개수
- 매일 자동 정리: 기본 꺼짐. Orca가 켜져 있을 때만 동작
- 새 worktree: Setup script도 `orca.yaml`도 없는 프로젝트면 `deps`를 자동 실행 (기본 켜짐)

### 페어링한 다른 PC

페어링한 PC(macOS, Linux)의 workspace를 선택하면 그 PC의 Orca에 터미널을 잠깐 열어 **그 PC에 설치된**
이 plugin을 실행하고 결과를 가져온다. 안전 검사도 그 PC에서 한다. 매일 자동 정리는 PC마다 따로 켠다.
SSH로만 연결한 서버와 Windows PC는 지원하지 않으며, 정리할 때 SSH 프로젝트는 건너뛴다.

유예 기간과 자동 실행은 Settings → Plugins에서 바꾼다.

## 의존성 (`deps`)

Orca 프로젝트 설정의 Setup script에 등록:

```sh
/path/to/orca_janitor/orca-janitor deps            # 루트만
/path/to/orca_janitor/orca-janitor deps . backend  # 하위 폴더 포함
```

| 파일 | 동작 |
|---|---|
| `pnpm-lock.yaml` | pnpm store에서 `pnpm install --frozen-lockfile --prefer-offline` |
| `package-lock.json` | lockfile이 같은 다른 checkout의 `node_modules`를 APFS clone한 뒤 `npm install --prefer-offline` |
| `uv.lock` | uv 캐시에서 `uv sync --frozen` |
| `requirements.txt` | `uv venv` + `uv pip install` |

## 정리 (`clean`)

```sh
./orca-janitor clean                       # 미리보기 (삭제 안 함)
./orca-janitor clean --apply               # 삭제
./orca-janitor clean --apply --only PATH   # 기간과 상관없이 이것만 삭제 (안전 검사는 유지)
./orca-janitor clean --on "mac mini"        # 페어링한 PC에서 미리보기 (JSON)
./orca-janitor clean --merged-days 0.5 --idle-days 14 --repo PATH
```

각 worktree의 디스크 사용량과 합계도 보여준다. APFS clone으로 공유하는 블록은 worktree마다 중복 집계된다.

Orca에 등록된 모든 git repo의 worktree가 대상 (Orca 밖에서 만든 것 포함).
merge 후 1일, 또는 merge 여부와 무관하게 30일 미사용이면 삭제한다. 브랜치는 남는다.

다음은 항상 유지: 메인 checkout, 미커밋 변경, `.env` 등 재생성 불가 파일, 실행 중인 프로세스가
쓰는 폴더, lock/pin된 worktree, 다른 곳에 없는 detached 커밋.

## 테스트

```sh
python3 tests/test_janitor.py
orca plugin test .
orca plugin check .
```
