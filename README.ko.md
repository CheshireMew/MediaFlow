# 🌊 MediaFlow

[中文](README.md) · **한국어**

**MediaFlow**는 로컬에서 영상 자막을 만들고 처리하는 워크스테이션입니다. Electron, React와 Python(FastAPI)으로 구축해 영상 다운로드부터 음성 전사, 번역, 합성까지 한곳에서 처리합니다.

## ✨ 주요 기능

- **📽️ 미디어 다운로드** — 내장된 yt-dlp 연동으로 여러 플랫폼의 영상과 오디오, 샤오위저우(Xiaoyuzhou)의 공개 팟캐스트 에피소드를 분석하고 다운로드합니다.
- **📝 음성 전사** — Whisper 모델을 통합해 로컬 GPU로 전사를 가속합니다.
- **🌍 번역 워크플로**
  - DeepSeek, OpenAI, Google Gemini, Anthropic Claude, GLM, MiniMax, SiliconFlow와 사용자 지정 API를 지원합니다.
  - **용어집**을 활용해 전문 용어를 정확히 번역합니다.
  - **사용자가 직접 검토**할 수 있도록 파형, 실시간 미리 보기, 단축키를 지원하는 시각적 자막 편집기를 제공합니다.
- **🎬 영상 합성**
  - **해상도 자동 조정**으로 영상 해상도를 감지해 4K, 1080p, 720p에 맞게 자막과 워터마크를 표시합니다.
  - **워터마크**의 위치 프리셋, 투명도 조절과 자동 크기 조정을 지원합니다.
- **안정적인 데스크톱 작업** — 백그라운드 작업을 저장하고 일시 중지하거나 중단 지점부터 재개할 수 있습니다. 앱을 닫을 때는 작업 공간이 디스크에 저장됐는지 확인하고 전용 제어 파이프로 백엔드에 작업을 정리한 뒤 종료하도록 요청합니다. 제한 시간을 넘겨 강제 중지하면 종료 실패로 기록합니다.
- **명시적인 실행 규격** — 백엔드 상태, 작업 프로토콜과 Electron 브리지 기능은 버전별 규격을 따릅니다. 프런트엔드 타입은 백엔드 모델에서 생성합니다.

## 🏗️ 프로젝트 구조

```
Mediaflow/
├── backend/              # Python 백엔드(FastAPI)
│   ├── api/v1/           # HTTP / WebSocket 인터페이스
│   ├── application/      # 워크플로 조정 및 사용 사례 계층
│   ├── core/             # 컨테이너, 작업 시스템, 단계 등록
│   ├── services/         # 다운로드, 전사, 번역, 합성 등의 서비스
│   └── utils/            # 기반 유틸리티
├── frontend/             # Electron + React 프런트엔드
│   ├── electron/         # Electron 메인 프로세스 / preload
│   ├── src/
│   │   ├── components/   # UI 구성 요소
│   │   ├── hooks/        # 프런트엔드 비즈니스 로직
│   │   ├── pages/        # 페이지 진입점
│   │   ├── services/     # 프런트엔드 서비스 계층
│   │   └── stores/       # 상태 관리
├── scripts/
│   ├── debug/            # 수동 문제 진단 및 재현 스크립트
│   ├── setup/            # 환경과 모델 설치 스크립트
│   └── verify/           # 수동 검증 및 스모크 테스트 스크립트
├── tests/
│   ├── api/              # 백엔드 인터페이스 테스트
│   ├── application/      # 애플리케이션 계층 테스트
│   ├── core/             # 핵심 스케줄링과 파이프라인 테스트
│   ├── services/         # 서비스 계층 테스트
│   └── fixtures/         # 테스트 샘플 및 픽스처
├── docs/                 # 문서와 문제 기록
├── contracts/            # 작업 및 데스크톱 브리지 실행 규격
├── .project-steward/     # 관리 대상 실행 결과물과 프로젝트 운영 규격
├── archive/              # 실행, 빌드 및 테스트에서 제외된 과거 구현
├── workspace/            # 기본 다운로드 및 처리 결과 폴더(Git 제외)
├── output/               # 로컬 검증 결과 폴더(Git 제외)
├── models/               # 모델 가중치 폴더(Git 제외)
└── user_data/            # 사용자 데이터 및 로컬 설정(Git 제외)
```

### 디렉터리 규칙

- `backend/`, `frontend/`, `tests/`, `scripts/`는 지속적으로 관리하는 소스 폴더입니다.
- 개발 모드에서 `workspace/`, `output/`, `models/`, `user_data/`는 저장소 내 로컬 실행 데이터 폴더입니다. Git에 커밋하지 마세요.
- Windows 데스크톱 배포판은 변경 가능한 실행 데이터, 모델과 도구를 우선 `D:\Tools\MediaFlow\runtime`에 기록합니다. `MEDIAFLOW_RUNTIME_DIR`로 다른 위치를 지정할 수 있습니다. D 드라이브를 사용할 수 없고 이 변수도 설정하지 않았을 때만 시스템 사용자 데이터 폴더를 사용합니다.
- `scripts/debug/`와 `scripts/verify/`는 수동 진단과 검증용이며 `pytest` 자동 테스트에 포함되지 않습니다.

## 🚀 빠른 시작

### 1. 최초 설정

새 PC에서 GitHub의 프로젝트를 받은 뒤 로컬 Python 가상 환경과 프런트엔드 의존성을 다시 구성해야 합니다. `.venv/`와 `node_modules/`는 로컬에서 생성되므로 Git에 포함되지 않습니다.

Python은 최소 3.11, 권장 버전은 3.12 이상입니다. 초기 설정 스크립트는 실제 인터프리터와 `.venv`를 확인해 yt-dlp가 더 이상 지원하지 않는 Python 3.10을 계속 사용하지 않도록 합니다. `MEDIAFLOW_PYTHON`으로 인터프리터 경로를 지정할 수도 있습니다.

```powershell
git clone https://github.com/CheshireMew/MediaFlow.git
cd MediaFlow
npm run setup
```

중국 내 네트워크에서 Electron이나 npm 패키지 다운로드가 느리면 미러로 초기 설정을 진행하세요.

```powershell
npm run setup:cn
```

Windows 배치 파일을 직접 실행해도 됩니다.

```powershell
setup.bat
```

초기 설정 스크립트는 다음 작업을 자동으로 수행합니다.

- `.venv/` 생성
- `pyproject.toml`에 선언한 Python 의존성 설치
- `frontend/package-lock.json`에 해당하는 프런트엔드 의존성 설치
- 웹 페이지 분석용 헤드리스 Chromium 설치. 기존 `PLAYWRIGHT_BROWSERS_PATH`가 있으면 사용하고 없으면 실행 폴더의 `tools/playwright`에 설치합니다. 나중에 설치하려면 개발 환경에서 `.\.venv\Scripts\python.exe run.py --install-browser`를, 데스크톱 배포판에서는 앱 설치 폴더에서 `.\resources\backend\mediaflow-backend.exe --install-browser`를 실행하세요.
- `MEDIAFLOW_PYTHON`은 가상 환경을 처음 만들 때만 적용됩니다. 개발 실행에는 프로젝트의 `.venv`를 사용합니다. 상대 경로로 지정한 `MEDIAFLOW_RUNTIME_DIR`는 프로젝트 루트를 기준으로 하며 다운로드, 전사 및 번역 결과를 그 아래의 `workspace`에 저장합니다. 실제 위치는 설정에서 확인할 수 있습니다. 새 요청에는 `filename`, `resolution`과 `codec`을 사용하세요. 다운로드 폴더, 파일명과 형식을 덮어쓰던 이전 매개변수는 더 이상 허용하지 않습니다.

### 2. 개발 모드 실행

```powershell
node scripts/dev.mjs
```

개발 모드에서는 루트의 `scripts/dev.mjs`가 백엔드, Vite 렌더러와 Electron을 함께 관리합니다. 백엔드와 프런트엔드를 따로 실행하지 마세요. 개발 프로세스 관리자가 사용 가능한 포트를 찾고 프런트엔드의 API 및 WebSocket 주소와 백엔드의 CORS origin을 설정한 뒤 Electron이 종료되면 하위 프로세스도 닫습니다.

### 3. Windows에서 한 번에 시작

```powershell
start.bat
```

## 🧪 테스트 및 검증

```powershell
# 백엔드 테스트
npm run test:backend

# 프런트엔드 테스트
npm run test:frontend

# 전체 테스트
npm run test

# 프런트엔드 정적 분석, 타입 검사 및 브라우저 종단 간 테스트
npm --prefix frontend run lint
npm --prefix frontend run typecheck
npm --prefix frontend run test:e2e
```

- `tests/`에는 자동화 테스트만 둡니다.
- `scripts/verify/`에는 수동 검증과 스모크 테스트 스크립트를 둡니다.
- `scripts/debug/`에는 문제 재현과 임시 진단 스크립트를 둡니다.
- Windows CI는 실제 PyInstaller 백엔드를 빌드하고 시작한 뒤 압축하지 않은 Electron 빌드에 포함해, 데스크톱 렌더러에서 확인한 백엔드 상태가 `ready`인지 검증합니다.

## 🛠️ 실행 환경과 의존성

- **Python** 3.11 이상. 잠금 파일과 CI 검증에는 PDM을 사용합니다.
- **Node.js** `^22.23.4 || ^24.22.1 || >=26.12.1`
- **프로젝트 의존성**은 Windows에서 `npm run setup`으로 설치합니다. 중국 내 네트워크에서는 `npm run setup:cn`을 사용할 수 있습니다.
- Windows 릴리스 빌드에는 PDM 2.28.0을 사용합니다. 루트의 `npm run build`와 `build_desktop.bat`는 순서대로 잠금 파일 확인, 도구 준비, 백엔드 재빌드 및 시작 검사를 마치고 데스크톱 앱을 빌드합니다. 프런트엔드만 컴파일하려면 `frontend`에서 `npm run build:app`을 실행하세요.
- **FFmpeg**는 정식 Windows 빌드에서 Gyan FFmpeg 8.1 essentials로 고정됩니다. 파일이 없으면 `npm run build`가 공식 릴리스 페이지에서 D 드라이브의 빌드 캐시로 다운로드합니다. 위치는 `MEDIAFLOW_BUILD_CACHE_DIR`로 바꿀 수 있습니다. 이어서 `contracts/bundled-tools.json`에 따라 배포 파일, 실행 파일 해시와 버전을 검증합니다. 기존 파일이 일치하지 않으면 빌드를 중단합니다. 개발 환경에서는 시스템 PATH 사용을 명시할 수 있습니다.
- **Faster-Whisper CLI**는 설정에서 지정 버전의 Purfview Windows 독립형 CLI 패키지를 바로 설치할 수 있습니다. 내장 엔진으로 전사하거나 모델을 미리 준비할 필요가 없습니다. 먼저 디스크 여유 공간을 확인합니다. 로컬 모델이 없으면 임시 경로와 최종 경로 양쪽에서 오프라인 실행과 필수 매개변수를 검사하고, 모델이 있으면 CPU 전사도 검증합니다. 검증을 통과해야 설정과 설치 성공 상태를 저장하며 실패하면 이전 설치로 복구합니다. 설치 검증 중에는 모델을 자동 다운로드하지 않습니다. 첫 전사 때 선택한 모델을 준비합니다. 출처, 버전과 압축 파일의 SHA-256은 런타임 출처 기록에 남습니다.
  - 공식 저장소 https://github.com/Purfview/whisper-standalone-win
  - 릴리스 페이지 https://github.com/Purfview/whisper-standalone-win/releases/tag/Faster-Whisper-XXL
  - Windows 직접 다운로드 https://github.com/Purfview/whisper-standalone-win/releases/download/Faster-Whisper-XXL/Faster-Whisper-XXL_r245.4_windows.7z
- **GPU / CUDA** — 빠른 전사에는 NVIDIA 그래픽 카드를 권장합니다. 내장 `faster-whisper`의 GPU 전사에는 CUDA 12 런타임, cuBLAS for CUDA 12와 cuDNN 9 for CUDA 12가 필요합니다.
- **설치 의존성 목록**은 Python의 경우 `pyproject.toml`, 프런트엔드의 경우 `frontend/package.json`에 있습니다.

### YouTube 다운로드

공개 콘텐츠는 기본적으로 익명 다운로드하며 Chrome이나 Edge의 계정 쿠키를 자동으로 읽지 않습니다. YouTube 분석에는 Node.js 22 이상, yt-dlp와 호환되는 EJS와 BgUtils 재생 토큰 구성 요소를 사용합니다. 임시 재생 토큰은 계정 로그인 정보와 별개입니다. Windows 설치 스크립트가 이 구성 요소들을 설치하며 기존 환경에서는 아래 명령을 따로 실행할 수 있습니다.

```powershell
.\.venv\Scripts\python.exe scripts/setup/setup_youtube.py
```

설치에는 Git, Node.js와 npm이 필요합니다. 구성 요소는 기본적으로 `D:\Tools\MediaFlow\youtube`에 저장합니다. `MEDIAFLOW_YOUTUBE_TOOLS_DIR`로 다른 폴더를 지정할 때는 설치와 실행에 같은 설정을 사용하세요. 지정 버전의 원본 소스와 잠금 파일을 유지하며 필요할 때만 실행하고 상주 서비스는 시작하지 않습니다. 설치 후 열려 있던 앱을 재시작하세요. 설정에서 yt-dlp를 업데이트하면 필요한 EJS도 함께 업데이트합니다. 실패하면 기존 분석기와 EJS를 유지합니다.

플랫폼의 요청 제한, 봇 인증, 403 접근 거부, 재생 토큰 오류와 쿠키 읽기 실패는 각각 구분해 표시합니다. 익명 다운로드에도 플랫폼과 외부 연결망의 제한이 적용됩니다. 비공개 또는 회원 전용 콘텐츠는 사용자가 직접 접근 권한을 갖고 있어야 합니다.

### Faster-Whisper-XXL 콜드 스타트

Faster-Whisper-XXL은 독립형 CLI 패키지입니다. CLI로 전사할 때마다 새 `faster-whisper-xxl.exe` 프로세스가 시작됩니다. Windows가 처음 실행할 때 패키지에 포함된 수많은 Torch/CUDA/ONNX DLL을 로드하므로 첫 출력까지 수십 초가 걸릴 수 있습니다. Windows Defender 실시간 보호로 지연이 커질 수 있으며 이를 제외해도 파일 캐시가 비어 있거나 DLL 동적 로드, CUDA/Torch 초기화 때문에 기다려야 할 수 있습니다. 이 대기 시간은 MediaFlow의 CUDA 준비 상태 검사와 무관합니다. CLI에는 자체 CUDA 런타임이 포함되므로 내장 `faster-whisper`용 CUDA DLL 검사를 적용하지 않습니다.

앱은 현재 ASR 설정으로 백그라운드에서 짧은 오디오를 한 번 처리해 예열합니다. 예열 상태는 잠시만 유효하며 만료 후 전사 관련 화면에 다시 들어가면 재예열합니다. 실제 전사를 시작할 때 같은 모델과 장치의 예열이 진행 중이면 백엔드는 완료될 때까지 기다립니다. 두 XXL 프로세스의 초기화가 겹쳐 자원을 다투는 것을 막기 위해서입니다.

CLI 전사는 기본적으로 해당 언어의 인식 가이드를 적용하고 일반 문장부호를 유지합니다. 언어 자동 감지를 선택하면 캐시된 선택 모델로 시작 부분의 언어를 판별한 뒤 본 전사를 진행합니다. 문장부호, 휴지 구간과 단어별 시각에 따라 자막을 나누고 최종 저장 시에도 긴 문단으로 합치지 않고 경계를 유지합니다. 사용자가 직접 지정한 안내 문구는 그대로 전달합니다.

XXL 패키지의 출처를 신뢰할 수 있고 Windows Defender 실시간 검사 때문에 실제로 느려진 것이 확인된 경우에만 관리자 PowerShell에서 실행 폴더만 검사 제외 대상으로 추가할 수 있습니다. 아래는 배포판 기본 경로입니다. `MEDIAFLOW_RUNTIME_DIR`를 지정했다면 해당 경로로 바꾸세요.

```powershell
Add-MpPreference -ExclusionPath "D:\Tools\MediaFlow\runtime\tools\Faster-Whisper-XXL"
```

제외 항목 조회 및 제거

```powershell
(Get-MpPreference).ExclusionPath
Remove-MpPreference -ExclusionPath "D:\Tools\MediaFlow\runtime\tools\Faster-Whisper-XXL"
```

전체 드라이브를 제외하지 마세요. 실제 사용하는 XXL 폴더만 제외하세요.

### CUDA 의존성 수동 설치

내장 전사 엔진을 선택하고 연산 장치를 `cuda`로 지정한 경우에만 다음 NVIDIA 의존성을 설치해야 합니다. CPU 전사와 Faster-Whisper CLI에는 이 DLL 세트가 필요하지 않습니다.

Windows에서는 시스템 전체 설치를 권장합니다.

1. NVIDIA 그래픽 드라이버를 설치하고 `nvidia-smi`를 실행할 수 있는지 확인합니다.
2. CUDA Toolkit 12.x를 설치한 뒤 아래 예시처럼 `bin` 폴더를 PATH에 추가합니다.
   - `C:\Program Files\NVIDIA GPU Computing Toolkit\CUDA\v12.8\bin`
3. cuDNN 9 for CUDA 12를 설치한 뒤 아래 예시처럼 cuDNN의 `bin` 폴더를 PATH에 추가합니다.
   - `C:\Program Files\NVIDIA\CUDNN\v9.21\bin\12.9\x64`
4. 터미널을 다시 열거나 백엔드 프로세스를 재시작해 새 PATH를 적용합니다.

검증 명령

```powershell
nvidia-smi
where cudart64_12.dll
where cublas64_12.dll
where cudnn64_9.dll
```

앱의 `설정 → CUDA 준비 상태 검사`에서도 GPU 전사 요건을 충족하는지 확인할 수 있습니다. `nvidia-smi`의 `CUDA Version`은 드라이버가 지원하는 최대 CUDA API 버전입니다. CUDA Toolkit이나 cuDNN 설치 여부는 준비 상태 검사와 `where` 명령으로 위 DLL을 찾을 수 있는지 확인해 판단합니다.

참고 자료
- CUDA Toolkit: https://developer.nvidia.com/cuda-downloads
- cuDNN: https://developer.nvidia.com/cudnn
- faster-whisper GPU requirements: https://github.com/SYSTRAN/faster-whisper#gpu

## ⚙️ 설정 안내

### LLM 제공업체

- 설정에서 DeepSeek, OpenAI, Google Gemini, Anthropic Claude, GLM, MiniMax, SiliconFlow 프리셋을 제공합니다. OpenRouter를 사용하려면 사용자 지정 API를 선택하세요.
- OpenAI 호환 사용자 지정 API도 지원합니다. `Base URL`, `API Key`와 `Model`을 직접 입력하세요.
- 제공업체를 추가하거나 편집할 때 ‘연결 테스트’ 버튼으로 API가 동작하는지 확인할 수 있습니다.

### API 키 저장

- API 키는 런타임 루트의 `user_data/user_settings.json`에 저장합니다.
- Windows에서는 DPAPI를 우선 사용해 로컬 PC의 현재 사용자 단위로 암호화합니다.
- DPAPI를 사용할 수 없으면 암호화 실패로 사용이 막히지 않도록 읽을 수 있는 평문으로 저장합니다.
- 설정 파일에 `api_key_encrypted: true/false`로 암호화 여부를 명시합니다.
- 개발 모드의 `user_data/`와 `data/`는 `.gitignore`에서 제외하며 배포판의 사용자 데이터는 저장소 밖에 둡니다.

### 영상 및 자막 폴더

- 다운로드한 영상과 오디오, 전사 및 번역 자막을 모두 `workspace/`에 직접 저장합니다. 다운로드 중인 조각은 `.temp/downloads/`에 남기고 최종 폴더에는 완성된 파일만 넣습니다.

### 진단 로그

- 배포판은 기본적으로 `INFO` 수준에서 LLM 요청 수, 역할, 본문 글자 수와 응답 구조 등 요약만 기록합니다. 프롬프트, 자막과 모델 응답 본문은 기록하지 않습니다.
- 일시적으로 문제를 진단할 때는 `ENABLE_DETAILED_LLM_LOGGING=true`로 전체 LLM 요청과 응답 기록을 켤 수 있습니다. 진단이 끝나면 바로 끄세요.
- `LOG_LEVEL`은 `TRACE / DEBUG / INFO / SUCCESS / WARNING / ERROR / CRITICAL` 중에서 선택할 수 있습니다. 지정하지 않으면 일반 모드는 `INFO`, `DEBUG=true`일 때는 `DEBUG`를 사용합니다.
- 백엔드 로그는 `runtime/user_data/logs/mediaflow.log`, Electron 메인 프로세스 로그는 같은 폴더의 `mediaflow-desktop.log`에 기록합니다. 둘 다 10MB 단위로 순환하며 7일간 보관합니다.

### 용어집

용어집은 런타임 루트의 `user_data/glossary.json`에 저장됩니다. 이전 `data/glossary.json`은 새 경로로 단방향 이전합니다. 새 파일이 이미 있으면 이를 우선하며 기존 파일은 복구용으로 보존합니다. 저장에 실패하면 메모리의 변경 사항을 확정하지 않고 화면에 입력값을 남겨 다시 시도할 수 있게 합니다.

### 작업 이력

- 기본적으로 완료, 실패, 취소된 작업 중 최근 100건을 보관합니다. 한도를 넘으면 백엔드가 이력 정리 내역을 명시적으로 기록합니다.
- `TASK_HISTORY_LIMIT` 환경 변수로 보관 건수를 조정할 수 있습니다. 최솟값은 1입니다. 실행 중이거나 일시 중지된 복구 가능 작업에는 이 한도를 적용하지 않습니다.
- 최종 파일에는 읽기 쉬운 이름을 사용하고 같은 이름이 있으면 `(1)`, `(2)`를 붙여 보존합니다. 과거 작업은 각각 실제 파일을 가리키며 더 이상 `.mediaflow-tasks` 폴더나 해시 파일명을 만들지 않습니다. 자막에는 연결할 수 있도록 원본 미디어도 기록합니다. 자동으로 이름을 붙인 합성 영상은 기존 파일을 덮어쓰지 않습니다. 수동으로 이름을 바꾸고 덮어쓰기를 승인하면 최종 저장 전에 파일 버전을 다시 확인합니다. 렌더링 중 대상이 변경되면 덮어쓰기를 중단하고 해당 작업의 완성 영상은 따로 보존합니다.
- 편집기 번역과 내보내기는 요청 시점의 자막 스냅샷을 사용합니다. 원본 자막은 직접 저장할 때만 바뀝니다. 번역 화면에서 파일과 원문 버전별로 수동 초안을 보관하며 재번역 전에 확인을 요청합니다. 클립 상세 정보에 각 구간의 원본 영상 시간 범위를 보존해 다시 편집할 때 원본 타임라인을 사용합니다.
- 작업 공간은 문서별로 따로 저장합니다. 스냅샷이나 로그 손상을 감지하면 원본을 보존하고 복구 가능한 부분을 같은 폴더의 `.recovered-N` 파일에 기록한 후 저장을 계속합니다.
- 작업 연결이 끊기면 데스크톱 백엔드 주소를 다시 조회하고 실시간 알림이 복구될 때까지 HTTP로 작업을 동기화합니다. 백엔드 재시작 후에는 새 프로세스의 상태가 기준입니다. 실패한 작업에서도 기존 결과물을 볼 수 있습니다. 재시도 시 파일 검증 후 미완료 단계부터 이어갑니다. 저장된 실행 설정을 바꾸려면 새로 작업을 제출하세요.
- 다운로드 중간 파일은 최종 저장 성공, 실패 또는 취소 후 정리합니다. 일시 중지된 다운로드의 임시 데이터는 최근 사용 순으로 최대 24시간, 총 2GiB까지 보관하며 한도를 넘기면 다시 다운로드할 수 있습니다. 아직 최종 저장에 필요한 파일은 별도로 보존합니다.
- 파일 식별, 최종 디스크 저장과 결과 등록에 모두 성공해야 작업이 완료됩니다. 진행 중에는 최대 99%까지만 표시하고 완료 시 100%로 표시합니다. 이미 저장한 다운로드는 후속 단계 실패나 이동 중단 후에도 다시 사용할 수 있습니다.
- 작업 제출 시 현 자막, 워터마크와 사용 가능한 번역 설정을 실행 스냅샷으로 저장합니다. 아직 설정하지 않은 번역 서비스는 앞선 다운로드나 전사 도중 설정할 수 있습니다. 각 단계 시작 전에는 실제로 사용할 미디어와 체크포인트 파일만 확인합니다. 필요한 입력이 변경된 경우 작업을 다시 제출해야 하며 사용하지 않는 예비 경로는 실행에 영향을 주지 않습니다. 실행 스냅샷이 없는 이전 작업도 복구할 수 있습니다. 작업 ID와 완료한 단계를 유지하고 복구 시점의 입력과 설정으로 남은 단계의 스냅샷을 만들어 저장한 뒤 기존 체크포인트부터 계속합니다. 완료한 단계의 원본 입력이나 제공업체 설정은 다시 요구하지 않습니다.

## 📋 실행 및 유지 관리 기준

- 현재 정식 기능과 명시적 제외 항목은 `FEATURE_INVENTORY.md`를 참조하세요.
- 작업 및 데스크톱 브리지 버전은 `contracts/runtime-contract.json`에 있습니다. 변경 후에는 프런트엔드 API 타입을 다시 생성하고 검사해야 합니다.
- 정식 설치 파일에 포함된 도구의 출처, 버전, 해시와 라이선스 파일은 `contracts/bundled-tools.json`, `THIRD_PARTY_NOTICES.md`와 `third_party_licenses/`를 참조하세요.
- 모델과 외부 도구의 공간 요구량, 재사용 식별 정보, 출처 증빙과 중단 처리는 `.project-steward/storage-contract.json`에 명시합니다.
- `archive/`는 과거 참고 자료만 보존하며 실행, 빌드와 테스트에서 제외됩니다. 범위는 `archive/README.md`를 참조하세요.

## ⭐ Star History

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="https://raw.githubusercontent.com/CheshireMew/MediaFlow/star-history/star-history-dark.svg"
  />
  <source
    media="(prefers-color-scheme: light)"
    srcset="https://raw.githubusercontent.com/CheshireMew/MediaFlow/star-history/star-history.svg"
  />
  <img
    alt="GitHub Star History"
    src="https://raw.githubusercontent.com/CheshireMew/MediaFlow/star-history/star-history.svg"
  />
</picture>

## ⚖️ 라이선스 및 외부 리소스

MediaFlow에서 직접 작성한 코드와 프로젝트 문서는 `AGPL-3.0-or-later`를 따릅니다. 저작권은 `Copyright (c) 2026 CheshireMew`입니다. 전체 약관은 [`LICENSE`](LICENSE), 적용 버전 및 면책 사항은 [`LICENSE-NOTICE.md`](LICENSE-NOTICE.md), 적용 범위, 제외 사항과 변경 이력은 [`LICENSING.md`](LICENSING.md)를 참조하세요.

Windows 설치 파일에는 아래 리소스가 수정 없이 포함되며 각 원본 라이선스가 그대로 적용됩니다.

| 리소스 | 원본 및 라이선스 | 프로젝트 내 용도와 변경 사항 |
| --- | --- | --- |
| FFmpeg 8.1 essentials build(`ffmpeg.exe`, `ffprobe.exe`) | [Gyan Doshi FFmpeg Builds](https://www.gyan.dev/ffmpeg/builds/), GPL-3.0-only | 미디어 분석, 디코딩, 인코딩과 컨테이너 처리용입니다. 소스나 바이너리 변경 없이 Windows 패키지에 그대로 포함합니다. 정확한 버전, 소스 커밋, 압축 파일과 바이너리 해시는 [`contracts/bundled-tools.json`](contracts/bundled-tools.json)을 참조하세요. |
| LXGW WenKai Regular | [LXGW WenKai](https://github.com/lxgw/LxgwWenKai), SIL Open Font License 1.1, Copyright 2021-2026 LXGW / Copyright 2020 The Klee Project Authors | 화면과 자막용 글꼴로, 수정 없이 그대로 배포합니다. |
| Electron, Chromium, Node.js 및 패키지 관리자 의존성 | 각 구성 요소의 원본 프로젝트와 라이선스 | 데스크톱 런타임과 앱 의존성을 구성합니다. 잠금 파일로 버전을 고정하며 기존 라이선스를 변경하지 않습니다. |

설치 파일에는 프로젝트 라이선스, 적용 범위 안내, [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)와 `third_party_licenses/`의 해당 문서가 포함됩니다. 실행 중 사용자 조작에 따라 다운로드하는 도구, 모델 및 미디어에 대해 MediaFlow는 원저작권을 주장하지 않습니다. 적용 범위는 위의 외부 리소스 고지와 [`LICENSING.md`](LICENSING.md)에 기록되어 있습니다.
