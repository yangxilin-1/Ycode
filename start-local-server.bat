@echo off
chcp 65001 >nul
title llama-server - gemma-4-26B-A4B

set LLAMA_SERVER=D:\A-work\model-project\Ycode-desk\llama.cpp\build\bin\Release\llama-server.exe
set MODEL_PATH=D:\A-work\model-project\mode-b\models\gemma-4-26B-A4B\gemma-4-26B-A4B-it-UD-IQ3_S.gguf
set HOST=127.0.0.1
set PORT=8090

echo ============================================
echo   llama-server local model service
echo   Model: gemma-4-26B-A4B
echo   Listen: http://%HOST%:%PORT%
echo ============================================
echo.

if not exist "%LLAMA_SERVER%" (
    echo [ERROR] llama-server.exe not found: %LLAMA_SERVER%
    echo Please build llama.cpp first.
    pause
    exit /b 1
)

if not exist "%MODEL_PATH%" (
    echo [ERROR] Model file not found: %MODEL_PATH%
    pause
    exit /b 1
)

echo Starting llama-server ...
echo.

"%LLAMA_SERVER%" ^
    -m "%MODEL_PATH%" ^
    --host %HOST% ^
    --port %PORT% ^
    -ngl 99 ^
    -c 8192 ^
    --chat-template gemma

echo.
echo llama-server stopped.
pause
