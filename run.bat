@echo off
setlocal
cd /d "%~dp0"

if not exist ".venv\Scripts\python.exe" (
    where py >nul 2>nul
    if errorlevel 1 (
        echo Python launcher was not found. Install Python 3.11 or newer first.
        pause
        exit /b 1
    )
    echo Creating the project Python environment...
    py -3 -m venv .venv
    if errorlevel 1 (
        echo Could not create the Python environment.
        pause
        exit /b 1
    )
)

set "PYTHON=%~dp0.venv\Scripts\python.exe"

"%PYTHON%" -c "import flask, flask_sqlalchemy, pymysql" >nul 2>nul
if errorlevel 1 (
    echo Installing project dependencies...
    "%PYTHON%" -m pip install -r "%~dp0requirements.txt"
    if errorlevel 1 (
        echo Dependency installation failed. Check your internet connection and try again.
        pause
        exit /b 1
    )
)

echo Preparing the local database...
"%PYTHON%" -m flask --app run.py init-db
if errorlevel 1 (
    echo Database setup failed.
    pause
    exit /b 1
)

echo.
echo QuizDesk is starting. Open http://127.0.0.1:5000 in your browser.
echo Keep this window open while you use the app. Press Ctrl+C to stop it.
echo.
"%PYTHON%" run.py
endlocal
