# QuizDesk — Digital Mock Exam & Quiz Maker

A lightweight Flask + SQLAlchemy assessment MVP with a responsive vanilla HTML/CSS/JavaScript interface. It supports administrator-managed quizzes, student accounts, timed attempts, autosaved answers, server-side grading, review pages, and an admin results export.

## What is included

- Student registration, secure password hashing, login/logout, session cookies, and CSRF protection.
- Admin-only assessment and question management. Public registration always creates a student; administrators are bootstrapped from the command line.
- Single-answer multiple-choice and true/false questions.
- Mock exams, practice quizzes, and practice-question sets with exam-category filters.
- Published assessment browsing, attempt limits, stable question/option shuffling, server-enforced deadlines, autosave, resume, mark-for-review, and automatic submission.
- Duplicate question-text prevention within each assessment so every question set stays distinct.
- Server-side grading, answer review, attempt history, admin results table, and CSV export.
- SQLite for a no-setup local run; MySQL/MariaDB through `DATABASE_URL`.

This MVP focuses on the P0 launch flow. Email password reset, short answers, multi-select, scheduling, and question-bank reuse are not included yet.

## Requirements

- Python 3.11 or newer
- Packages in `requirements.txt`
- SQLite (included with Python) or MySQL/MariaDB

## Run locally

**Windows quick start:** double-click `run.bat`, then open <http://127.0.0.1:5000>. Keep the terminal window open while using the app. The first run creates a virtual environment, installs dependencies, and initializes the SQLite database.

Or run the commands manually in PowerShell from the project folder:

```powershell
py -3.11 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
flask --app run.py init-db
flask --app run.py create-admin
flask --app run.py run
```

Open <http://127.0.0.1:5000>. Students can register from the sign-in page. Create and publish assessments from the administrator account.

For production, set a unique `SECRET_KEY`, set `FLASK_ENV=production` to enable secure session cookies, configure `DATABASE_URL`, and serve through HTTPS with a production WSGI server. Example MySQL URL:

```text
mysql+pymysql://quizdesk_user:password@localhost/quizdesk
```

Never use the development secret in a deployed environment.

## Tests

```powershell
python -m unittest discover -s tests -v
```
