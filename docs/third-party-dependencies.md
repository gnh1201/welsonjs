# 오픈소스SW 검증에서 지적된 서드파티 의존성

[English version](third-party-dependencies.en.md)

2026-08-05 오픈소스 소프트웨어 검증(OPENUP)은 0.2.7.50 스냅샷에서 알려진 취약점이 있는 구성 요소 세 가지를 보고했고, 이슈 #434로 등록되었다. 이 문서는 각 구성 요소가 무엇이었는지, WelsonJS에 아직 있는지, 어떻게 처리했는지를 적는다. 이후 검증이 이 문서와 대조해 읽을 수 있게 썼다.

## Google.Protobuf 3.28.2 — CVE-2026-0994

**현재: 빌드에 없고, 배포하지도 않는다.**

이 패키지는 `WelsonJS.Service`의 gRPC 하트비트 클라이언트(`Grpc.Core` 2.46.6, `Grpc.Tools` 2.67.0, `heartbeat.proto`)를 통해 들어왔다. 그 클라이언트는 ClamAV, Elasticsearch 코드와 함께 0.2.7.62에서 제거되었다(커밋 `38dc60fe`, "Replace log4net with Trace-based logging"). `packages.config`와 `WelsonJS.Service.csproj`는 Google.Protobuf나 Grpc 패키지를 참조하지 않고, C# 소스도 이들을 쓰지 않으며, 빌드 단계도 `app/assets/protos/heartbeat.proto`를 컴파일하지 않는다.

남아 있던 것은 빌드 메타데이터였다. `WelsonJS.Service/app.config`의 `Google.Protobuf`와 `Grpc.*` 어셈블리 다섯 개에 대한 바인딩 리디렉션, 그리고 `WelsonJS.Service.csproj` 맨 위의 `Grpc.Tools` props 임포트이다. 이번 변경에서 둘 다 제거했다.

CVE-2026-0994는 **Python** 구현의 `google.protobuf.json_format.ParseDict()`에서 재귀 깊이 제한을 우회하는 문제이다. GitHub 권고 데이터베이스와 NVD는 이 취약점을 Python 패키지에만 올린다. NuGet으로 배포된 Google.Protobuf 중 영향을 받는 것으로 올라온 것은 없다. 그래도 패키지의 어떤 부분도 남아 있지 않으므로, 이 지적 사항은 업그레이드가 아니라 제거로 닫혔다.

## is.js 0.9.0 — CVE-2020-26302

**현재: is.js 0.9.0.2로 유지한다. 0.9.0의 WelsonJS 빌드이며, 취약한 패턴을 다시 썼다.**

`app.js`는 프레임워크 위의 애플리케이션을 위해 이 라이브러리를 전역 `is`로 제공한다. CVE-2020-26302는 `is.url()` 정규식의 ReDoS이고, is.js에는 패치 릴리스가 없다. 마지막 버전은 0.9.0이다. 의존성을 올릴 수 없어 WelsonJS는 `app/assets/js/is-0.9.0.2.js`를 배포한다. 0.9.0 릴리스의 `is.js`에서 정규식 세 개를 다시 쓴 파일이다. 그 전에는 저장소 모듈 `lib/is.js`로 라이브러리를 대체했으나, 라이브러리의 동작을 그대로 유지하는 이 빌드를 위해 그 시도는 거두었다.

- `is.url()`: 호스트 이름 레이블이 `(?:[a-z\u00a1-\uffff0-9]-*)*[a-z\u00a1-\uffff0-9]+`였다. 반복되는 그룹 안에 다시 반복되는 그룹이라 `http://` 뒤에 `aa.`를 반복한 값에서 지수적으로 역추적한다(30번 반복에 V8에서 약 30초). 지금은 `[a-z\u00a1-\uffff0-9]+(?:-+[a-z\u00a1-\uffff0-9]+)*`이다. 같은 레이블(글자나 숫자로 시작하고 끝나며 하이픈을 넣을 수 있음)을, 각 레이블을 맞추는 방법이 하나뿐이도록 적는다.
- `is.email()`: 도메인 부분에 같은 결함이 있었다. 레이블에 점이 들어갈 수 있고, 레이블이 점과 함께 반복된다. `a@` 뒤에 `a.`를 30번 반복하면 약 30초가 걸렸다. 지금은 한 글자를 두 가지 방법으로 맞출 수 없는 한 번의 검사로, 같은 도메인 집합을 적는다. 도메인은 글자나 숫자로 시작하고 글자로 끝나며, 글자나 숫자와 글자 사이에 점이 있다.
- `is.ipv6()` (0.9.0.2): 0.9.0 패턴은 lookahead, 매치되지 않았을 수 있는 그룹에 대한 역참조, 반복 그룹 안의 빈 대안에 기대고 있었다. JScript 엔진은 이를 V8과 다르게 평가해 `2001:db8::1` 같은 올바른 주소를 거부했다. 지금은 주소 형식을 나열한다. 그룹 여덟 개, `::` 앞뒤에 최대 일곱 그룹, 그룹 여섯 개 또는 최대 다섯 그룹의 `::` 뒤에 IPv4 주소이다. 그 구문은 쓰지 않는다. V8에서 0.9.0 패턴과 같은 값을 받아들이고 거부한다.
- `is.VERSION`은 `0.9.0.2`이다. 0.9.0 릴리스는 여전히 `0.8.0`이라고 적혀 있었다. 0.9.0.1에는 앞의 두 변경만 있었다.

그 밖에는 바꾸지 않았으므로, 다른 검사와 브라우저·장치 판별은 0.9.0과 같다.

검증: 다시 쓴 패턴을 0.9.0 패턴과 V8에서 비교했다. 무작위 문자열 60만 개와, 판정에 영향을 주는 문자로 만든 길이 7에서 10까지의 모든 문자열(올바른 값 포함, 약 550만 개)에서 답이 항상 같았다. 5만 번 반복한 적대적 값에는 10 ms 안에 답한다. `is.ipv6()` 패턴도 같은 방식으로 약 1,100만 개 값(무작위 400만 개, 나머지는 해당 문자로 만든 짧은 문자열 전부)을 비교해 차이가 없었다. `cscript`에서는 올바른 주소와 잘못된 주소 33개에 대해 0.9.0 패턴의 V8 답과 같다. `cscript`에서 `data/test-misc.json`의 `testloader.js is_test`는 전역 `is`와, 4에서 6 KB 적대적 값에 대한 응답 시간(7 ms와 1 ms)을 확인한다.

## jQuery 1.12.4.1 — CVE-2020-11023, CVE-2020-11022, CVE-2015-9251, CVE-2019-11358

**현재: IE 6–8 폴백은 jQuery 1.12.4의 WelsonJS 보안 빌드인 jQuery 1.12.4.1이다. jQuery 3.5.1은 그대로이다.**

`lib/browser.js`는 시작할 때 라이브러리를 고른다. `Browser.getIEVersion()`이 9 미만이면 jQuery 1.12.4.1을, 그 밖에는 jQuery 3.5.1을 불러온다. `getIEVersion()`은 조건부 주석으로 문서 모드를 읽으므로, IE 6–8과 함께 IE 7 또는 IE 8 호환성 보기로 페이지를 그리는 이후 IE도 폴백을 쓴다. jQuery 3.x는 IE 9 이상이 필요하고 jQuery 2.x는 IE 6–8에서 동작하지 않는다. 그래서 Windows XP SP3(IE 8 이하의 MSHTML)이 지원 플랫폼인 동안 폴백은 1.12 계열에 둔다. 네 권고는 모두 jQuery 3.5.0에서 고쳐졌으므로 3.5.1 분기에는 해당하지 않는다. 그 파일의 다이제스트는 `code.jquery.com`의 공식 파일이다(`jquery-3.5.1.min.js` `sha384-ZvpUoO/+PpLXR1lu4jmpXWu80pZlYUAfxl5NsBMWOEPSjUn/6Z/hRTt8+pR6L4N2`).

1.x 계열은 1.12.4에서 끝났고, 1.12.4에도 같은 네 권고가 있다. `app/assets/js/jquery-1.12.4.1.js`는 그 릴리스(`https://code.jquery.com/jquery-1.12.4.js`, 293,430바이트, `sha384-KcyRSlC9FQog/lJsT+QA8AUIFBgnwKM7bxm7/YaX+NTr4D00npYawrX0h+oXI3a2`)에 아래 보안 수정만 넣은 파일이다. `jQuery.fn.jquery`는 `1.12.4.1`이다. 수정하지 않은 `jquery-1.11.3.min.js` 폴백은 더 이상 불러오지도 복원하지도 않는다. 설치 프로그램도 그 파일을 넣지 않는다. 이전 버전이 남긴 파일은 그대로 둔다. 그 다이제스트가 `app/assets/retired-assets.txt`에 있으므로 복원 스크립트는 실패하지 않고 건너뛴다.

- CVE-2019-11358: `jQuery.extend`는 `__proto__`라는 키를 읽거나 쓰기 전에 건너뛴다. jQuery 3.4.0과 같다. `__proto__` 키의 값이 `{polluted: "yes"}`인 객체를 깊게 확장하면 `Object.prototype.polluted`가 설정되었다.
- CVE-2020-11022, CVE-2020-11023: `jQuery.htmlPrefilter`는 HTML을 그대로 돌려준다. jQuery 3.5.0과 같으며, 스스로 닫는 태그를 펼치던 정규식은 제거했다. `<style><style /><img src=x>`를 `.html()`에 넘기면 `img` 요소가 만들어졌다. `<div/>`처럼 void 요소가 아닌 스스로 닫는 태그는 더 이상 `<div></div>`로 다시 쓰지 않는다. HTML 파서는 `<div class="a"/>`를 여전히 `div`로 해석한다.
- CVE-2020-11023: `<option>`과 `<optgroup>`은 `div.innerHTML = "<option></option>"`이 요소를 남기지 않을 때만 `<select multiple='multiple'>`로 감싼다. IE 9 이하가 그렇다. select 밖에 넣은 option을 버리므로, IE 6–8 폴백에서는 감싸기가 유지된다. 브라우저가 option을 유지하는 곳에서는 감싸기를 생략한다. 모든 option을 select로 감싸는 것이 `</option></select><img>`가 밖으로 나오게 했다. `wrapMap`의 다른 항목은 그대로이다.
- CVE-2015-9251: `jQuery.ajax`가 요청을 교차 출처로 판단한 뒤 `s.contents.script`를 `false`로 둔다. 콘텐츠 타입이 JavaScript처럼 보인다는 이유만으로 응답을 스크립트로 실행하지 않는다(gh-2432). `lib/http.js`의 `jqAjax()`는 `dataType` 없이 `jQuery.ajax()`를 부르며, 이 권고가 프레임워크로 들어오던 경로였다. `dataType`이 `"script"`인 요청은 여전히 스크립트 전송을 쓰고, 같은 출처 요청은 여전히 스크립트 콘텐츠 타입을 받아들인다.

수정하지 않은 1.12.4 파일과 1.12.4.1을 jsdom에서 불러 확인했다. 깊은 `__proto__` 확장은 1.12.4에서만 `Object.prototype`을 오염시킨다. `<style><style /><img>` 마크업은 1.12.4에서만 `img`를 만든다. `htmlPrefilter("<div class='x'/>")`는 1.12.4.1에서만 그대로이다. 교차 출처 `jQuery.ajax`의 `contents.script`는 1.12.4.1에서만 `false`이다. 두 파일 모두 스스로 닫는 `<div class="a"/>`는 그 class를 가진 `div`이고, `.html("<p>hi</p>")`는 문단을 넣으며, `<option value="1">`은 option이고, 같은 출처 ajax는 스크립트 콘텐츠 타입 검사를 유지하며, `dataType: "script"`는 `script`로 남는다. `node --check`는 1.12.4.1을 파싱한다. 이 파일은 IE나 `cscript`에서 실행하지 않았다.

Windows XP SP3이 지원 플랫폼(`README.md`)에서 빠지고, 이후 IE에서도 IE 7 또는 IE 8 호환성 보기로 페이지를 그리지 않게 되면, 폴백과 함께 불러오는 심(`html5shiv`, `respond`, `selectivizr`, `excanvas`, `jquery.html5-placeholder-shim`, IE 8용 `ie8` 플러그인)을 함께 지울 수 있다. `getIEVersion()`은 그 보기에서도 이 파일을 고른다.

## 이 변경 이후의 확인

- `app/assets/integrity.json`이 파싱되고, `app/assets/js` 아래의 `.integrity` sidecar는 모두 그 다이제스트가 목록에 있는 항목을 가진다. 반대 방향은 `restoreAppAssets.ps1`이 확인하며, URL이 없는 다이제스트에서 실패한다.
- 빌드 입력이나 소스 파일이 `Google.Protobuf`, `Grpc.Core`, `Grpc.Net.Client`를 참조하지 않는다. `app/assets/protos/heartbeat.proto`는 어떤 빌드에도 들어 있지 않다.
- `app.js`와 `testloader.js`가 파싱되고, `data/test-misc.json`은 `is_test` 항목이 있는 JSON으로 파싱된다.
- `is_test`는 is.js 0.9.0.2에 대해 `cscript`에서 통과한다.
- `WelsonJS.Service/app.config`는 올바른 XML이고, 남아 있는 바인딩 리디렉션은 바뀌지 않았다.
