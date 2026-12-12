@echo off
setlocal enabledelayedexpansion
title Push pool-site to GitHub
cd /d "%~dp0"

set REPO_URL=https://github.com/EMOETLVAI/Women-s-Fashion-Tips.git
set BRANCH=main

echo ============================================================
echo  Push pool-site to GitHub
echo  Repo: %REPO_URL%
echo  Dir : %CD%
echo ============================================================
echo.

REM 1. verify we are inside pool-site
if not exist "src\build.mjs" goto BAD_DIR
if not exist "package.json" goto BAD_DIR
if not exist "config\pool.json" goto BAD_DIR

REM 2. git must exist
git --version >nul 2>&1
if errorlevel 1 goto NO_GIT

REM 3. git identity - do NOT prompt here.
REM    Prompting caused garbage input (user pasted git's auth prompt line).
REM    Just report what we have and tell the user the exact commands to fix it.
set GIT_NAME=
set GIT_EMAIL=
for /f "delims=" %%i in ('git config --global user.name 2^>nul') do set GIT_NAME=%%i
for /f "delims=" %%i in ('git config --global user.email 2^>nul') do set GIT_EMAIL=%%i

if "%GIT_NAME%"=="" goto NO_IDENTITY
if "%GIT_EMAIL%"=="" goto NO_IDENTITY

REM sanity check: a real name must not contain :// or quote chars
echo %GIT_NAME% | findstr /c:"://" >nul && goto BAD_IDENTITY
echo %GIT_NAME% | findstr /c:"'" >nul && goto BAD_IDENTITY

echo [OK] identity: %GIT_NAME% ^<%GIT_EMAIL%^>

REM 4. .gitignore must exclude dist
if not exist ".gitignore" (
  echo dist/> .gitignore
  echo [FIX] created .gitignore
)
findstr /c:"dist/" .gitignore >nul
if errorlevel 1 (
  echo dist/>> .gitignore
  echo [FIX] appended dist/ to .gitignore
)

REM 5. init repo
if not exist ".git" (
  echo [1/5] git init
  git init -b %BRANCH%
) else (
  echo [1/5] existing repo found
)

REM 6. remote - MUST use delayed expansion inside the if block
git remote get-url origin >nul 2>&1
if errorlevel 1 (
  echo [2/5] add remote origin
  git remote add origin %REPO_URL%
) else (
  set CUR_URL=
  for /f "delims=" %%i in ('git remote get-url origin') do set CUR_URL=%%i
  echo [2/5] remote: !CUR_URL!
  if not "!CUR_URL!"=="%REPO_URL%" (
    echo.
    echo [STOP] remote mismatch
    echo   script: %REPO_URL%
    echo   actual: !CUR_URL!
    echo.
    echo   fix it:  git remote set-url origin %REPO_URL%
    goto END_FAIL
  )
)

REM 7. stage and inspect
echo.
echo [3/5] staging files
git add -A

echo.
echo ---------- files to be pushed ----------
git diff --cached --name-only
echo -------------------------------------------
echo.

git diff --cached --name-only > "%TEMP%\_stage.txt"

findstr /i /c:".xls" /c:".xlsx" /c:"ledger.json" /c:"docs.ndjson" /c:"facts.ndjson" /c:"articles.ndjson" "%TEMP%\_stage.txt" >nul
if not errorlevel 1 (
  echo [STOP] dangerous files staged:
  findstr /i /c:".xls" /c:".xlsx" /c:"ledger.json" /c:"docs.ndjson" /c:"facts.ndjson" /c:"articles.ndjson" "%TEMP%\_stage.txt"
  echo.
  echo fix: git reset
  del "%TEMP%\_stage.txt" >nul 2>&1
  goto END_FAIL
)

findstr /i /c:"dist/" "%TEMP%\_stage.txt" >nul
if not errorlevel 1 (
  echo [STOP] dist/ is staged - build output must not be pushed
  echo fix: git rm -r --cached dist   then   git reset
  del "%TEMP%\_stage.txt" >nul 2>&1
  goto END_FAIL
)
del "%TEMP%\_stage.txt" >nul 2>&1
echo [OK] staging area clean
echo.

REM 8. commit
REM No interactive prompt here: "set /p" looks like it hangs when the user
REM expects it to just proceed. Use a fixed message with a date instead.
echo [4/5] commit
for /f "tokens=1-3 delims=/- " %%a in ('date /t') do set TODAY=%%a-%%b-%%c
git commit -m "update: rebuild pool site %TODAY%"
if errorlevel 1 echo [NOTE] nothing new to commit, continuing to push

REM 9. push
echo.
echo [5/5] pushing to %BRANCH%
echo.
echo   Credentials when asked:
echo     Username = your GitHub username
echo     Password = Personal Access Token, NOT your login password
echo     Token page: GitHub - Settings - Developer settings - Personal access tokens
echo.
git push -u origin %BRANCH%
if errorlevel 1 goto PUSH_FAIL

echo.
echo ============================================================
echo  PUSH OK
echo ============================================================
echo.
echo Next steps:
echo   1. open repo, Actions tab, wait for "Build and deploy pool site" about 30s
echo   2. open https://emoetlvai.github.io/Women-s-Fashion-Tips/
echo   3. submit sitemap to Google Search Console and Bing
echo.
goto END_OK

:NO_GIT
echo [STOP] git not found. Install Git for Windows.
goto END_FAIL

:BAD_DIR
echo [STOP] wrong directory
echo        src\build.mjs / package.json / config\pool.json not found
echo        current dir: %CD%
goto END_FAIL

:NO_IDENTITY
echo [STOP] git identity is not set
echo.
echo   Run these two commands once, then run this bat again:
echo.
echo     git config --global user.name "EMOETLVAI"
echo     git config --global user.email "your-email@example.com"
echo.
goto END_FAIL

:BAD_IDENTITY
echo [STOP] git user.name looks wrong: [%GIT_NAME%]
echo        It must be a plain name, not a URL or prompt text.
echo.
echo   Fix it with:
echo     git config --global user.name "EMOETLVAI"
echo.
goto END_FAIL

:PUSH_FAIL
echo.
echo [FAIL] push failed. Common causes:
echo   1. auth failed - password must be a Personal Access Token
echo   2. remote has new commits - run: git pull --rebase origin %BRANCH%
echo   3. wrong repo url - check REPO_URL at top of this file
goto END_FAIL

:END_FAIL
echo.
pause
exit /b 1

:END_OK
pause
exit /b 0
