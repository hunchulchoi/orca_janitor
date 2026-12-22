# orca-janitor

Orca worktree용 의존성 캐시 설치 + 안전한 worktree 정리. Python 표준 라이브러리만 사용.

## 의존성 (`deps`)

Orca 프로젝트 설정의 Setup script에 등록:

```sh
/Users/hunchulchoi/projects/workspace/orca/orca_janitor/orca-janitor deps            # 루트만
/Users/hunchulchoi/projects/workspace/orca/orca_janitor/orca-janitor deps . backend  # 하위 폴더 포함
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
./orca-janitor clean --merged-days 0.5 --idle-days 14 --repo PATH
```

Orca에 등록된 모든 git repo의 worktree가 대상 (Orca 밖에서 만든 것 포함).
merge 후 1일, 또는 merge 여부와 무관하게 30일 미사용이면 삭제한다. 브랜치는 남는다.

다음은 항상 유지: 메인 checkout, 미커밋 변경, `.env` 등 재생성 불가 파일, 실행 중인 프로세스가
쓰는 폴더, lock/pin된 worktree, 다른 곳에 없는 detached 커밋.

## 테스트

```sh
python3 tests/test_janitor.py
```
