import json
import random
import secrets
from datetime import datetime, timedelta, timezone
from functools import wraps

from flask import Blueprint, jsonify, request, session
from sqlalchemy import func
from werkzeug.security import check_password_hash, generate_password_hash

from app import db
from app.models import Answer, Attempt, Option, Question, Quiz, User, utcnow

api = Blueprint("api", __name__)

EXAM_CATEGORIES = {
    "general",
    "upsc",
    "ssc",
    "banking",
    "railway",
    "defence",
    "police",
    "teaching",
    "engineering",
    "medical",
    "state",
    "other",
}


def error(message, status=400):
    return jsonify({"error": message}), status


def current_user():
    user_id = session.get("user_id")
    return db.session.get(User, user_id) if user_id else None


def login_required(handler):
    @wraps(handler)
    def wrapped(*args, **kwargs):
        if current_user() is None:
            return error("Please log in to continue.", 401)
        return handler(*args, **kwargs)

    return wrapped


def admin_required(handler):
    @wraps(handler)
    @login_required
    def wrapped(*args, **kwargs):
        if current_user().role != "admin":
            return error("Administrator access is required.", 403)
        return handler(*args, **kwargs)

    return wrapped


def data():
    payload = request.get_json(silent=True)
    return payload if isinstance(payload, dict) else {}


def serialize_quiz(quiz, include_questions=False):
    result = {
        "id": quiz.id,
        "title": quiz.title,
        "description": quiz.description,
        "kind": quiz.kind,
        "exam_category": quiz.exam_category,
        "duration_minutes": quiz.duration_minutes,
        "passing_score": quiz.passing_score,
        "attempt_limit": quiz.attempt_limit,
        "shuffle_questions": quiz.shuffle_questions,
        "shuffle_options": quiz.shuffle_options,
        "published": quiz.published,
        "question_count": len(quiz.questions),
        "total_points": sum(question.points for question in quiz.questions),
    }
    if include_questions:
        result["questions"] = [
            {
                "id": question.id,
                "text": question.text,
                "kind": question.kind,
                "points": question.points,
                "explanation": question.explanation,
                "position": question.position,
                "options": [
                    {"id": option.id, "text": option.text, "is_correct": option.is_correct}
                    for option in question.options
                ],
            }
            for question in quiz.questions
        ]
    return result


def exam_question(question):
    return {
        "id": question.id,
        "text": question.text,
        "kind": question.kind,
        "points": question.points,
        "options": [{"id": option.id, "text": option.text} for option in question.options],
    }


def iso_utc(value):
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc).isoformat()


def normalize_response(value, question):
    if question.kind == "true_false":
        if not isinstance(value, bool) and value not in ("true", "false"):
            raise ValueError("Choose true or false.")
        return value is True or value == "true"
    if not isinstance(value, (str, int)):
        raise ValueError("Choose one answer.")
    option_id = str(value)
    if not any(str(option.id) == option_id for option in question.options):
        raise ValueError("That answer is not one of the available options.")
    return int(option_id)


def grade_question(response, question):
    correct_ids = {option.id for option in question.options if option.is_correct}
    if question.kind == "true_false":
        expected = next((option.text.lower() == "true" for option in question.options if option.is_correct), None)
        return question.points if response is expected else 0
    return question.points if response in correct_ids else 0


def grade_attempt(attempt):
    score = 0.0
    questions = {question.id: question for question in attempt.quiz.questions}
    for answer in attempt.answers:
        question = questions.get(answer.question_id)
        if not question:
            continue
        try:
            response = json.loads(answer.response_json)
        except (TypeError, json.JSONDecodeError):
            continue
        score += grade_question(response, question)
    attempt.score = score
    attempt.max_score = sum(question.points for question in attempt.quiz.questions)
    attempt.status = "submitted"
    attempt.submitted_at = utcnow()
    db.session.commit()


def get_owned_attempt(attempt_id):
    attempt = db.session.get(Attempt, attempt_id)
    if not attempt or attempt.user_id != current_user().id:
        return None
    return attempt


def maybe_autosubmit(attempt):
    now = datetime.now(timezone.utc)
    expires_at = attempt.expires_at
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=timezone.utc)
    if attempt.status == "in_progress" and now >= expires_at:
        grade_attempt(attempt)
        return True
    return False


@api.get("/me")
def me():
    token = session.get("csrf_token")
    if not token:
        token = secrets.token_urlsafe(32)
        session["csrf_token"] = token
    user = current_user()
    return jsonify(
        {
            "user": (
                {"id": user.id, "name": user.name, "email": user.email, "role": user.role}
                if user
                else None
            ),
            "csrf_token": token,
        }
    )


@api.post("/auth/register")
def register():
    body = data()
    name = str(body.get("name", "")).strip()
    email = str(body.get("email", "")).strip().lower()
    password = body.get("password", "")
    if not name or len(name) > 120 or "@" not in email or len(email) > 255:
        return error("Enter a valid name and email address.")
    if not isinstance(password, str) or len(password) < 8:
        return error("Password must be at least 8 characters.")
    if User.query.filter_by(email=email).first():
        return error("An account with that email already exists.", 409)
    user = User(name=name, email=email, password_hash=generate_password_hash(password), role="student")
    db.session.add(user)
    db.session.commit()
    session.clear()
    session["user_id"] = user.id
    session["csrf_token"] = secrets.token_urlsafe(32)
    return jsonify({"user": {"id": user.id, "name": user.name, "email": user.email, "role": user.role}}), 201


@api.post("/auth/login")
def login():
    body = data()
    email = str(body.get("email", "")).strip().lower()
    password = body.get("password", "")
    user = User.query.filter_by(email=email).first()
    if not user or not isinstance(password, str) or not check_password_hash(user.password_hash, password):
        return error("Email or password is incorrect.", 401)
    session.clear()
    session["user_id"] = user.id
    session["csrf_token"] = secrets.token_urlsafe(32)
    return jsonify({"user": {"id": user.id, "name": user.name, "email": user.email, "role": user.role}})


@api.post("/auth/logout")
def logout():
    session.clear()
    return jsonify({"ok": True})


@api.get("/quizzes")
@login_required
def list_quizzes():
    user = current_user()
    query = Quiz.query.order_by(Quiz.created_at.desc())
    if user.role != "admin":
        query = query.filter_by(published=True)
    quizzes = query.all()
    if user.role == "admin":
        return jsonify({"quizzes": [serialize_quiz(quiz) for quiz in quizzes]})
    counts = dict(
        db.session.query(Attempt.quiz_id, func.count(Attempt.id))
        .filter(Attempt.user_id == user.id)
        .group_by(Attempt.quiz_id)
        .all()
    )
    active = {
        attempt.quiz_id: attempt.id
        for attempt in Attempt.query.filter_by(user_id=user.id, status="in_progress").all()
    }
    return jsonify(
        {
            "quizzes": [
                {
                    **serialize_quiz(quiz),
                    "attempts_used": counts.get(quiz.id, 0),
                    "active_attempt_id": active.get(quiz.id),
                }
                for quiz in quizzes
            ]
        }
    )


@api.post("/quizzes")
@admin_required
def create_quiz():
    body = data()
    title = str(body.get("title", "")).strip()
    kind = body.get("kind", "exam")
    if not title or len(title) > 180:
        return error("Quiz title is required (180 characters maximum).")
    if kind not in {"quiz", "exam", "practice"}:
        return error("Choose mock exam, practice quiz, or practice questions.")
    exam_category = str(body.get("exam_category", "general")).strip().lower()
    if exam_category not in EXAM_CATEGORIES:
        return error("Choose a supported exam category.")
    quiz = Quiz(
        title=title,
        description=str(body.get("description", "")).strip(),
        kind=kind,
        exam_category=exam_category,
        duration_minutes=body.get("duration_minutes", 30),
        passing_score=body.get("passing_score", 60),
        attempt_limit=body.get("attempt_limit", 1),
        shuffle_questions=body.get("shuffle_questions", False),
        shuffle_options=body.get("shuffle_options", False),
        created_by=current_user().id,
    )
    if not validate_quiz_settings(quiz):
        return error("Duration must be 1–600 minutes, passing score 0–100, and attempts 1–100.")
    db.session.add(quiz)
    db.session.commit()
    return jsonify({"quiz": serialize_quiz(quiz, True)}), 201


def validate_quiz_settings(quiz):
    if not isinstance(quiz.shuffle_questions, bool) or not isinstance(quiz.shuffle_options, bool):
        return False
    try:
        quiz.duration_minutes = int(quiz.duration_minutes)
        quiz.passing_score = float(quiz.passing_score)
        quiz.attempt_limit = int(quiz.attempt_limit)
    except (TypeError, ValueError):
        return False
    return (
        1 <= quiz.duration_minutes <= 600
        and 0 <= quiz.passing_score <= 100
        and 1 <= quiz.attempt_limit <= 100
    )


@api.get("/quizzes/<int:quiz_id>")
@login_required
def get_quiz(quiz_id):
    quiz = db.session.get(Quiz, quiz_id)
    if not quiz:
        return error("Quiz not found.", 404)
    if not quiz.published and current_user().role != "admin":
        return error("Quiz not found.", 404)
    return jsonify({"quiz": serialize_quiz(quiz, current_user().role == "admin")})


@api.put("/quizzes/<int:quiz_id>")
@admin_required
def update_quiz(quiz_id):
    quiz = db.session.get(Quiz, quiz_id)
    if not quiz:
        return error("Quiz not found.", 404)
    body = data()
    for boolean_field in ("shuffle_questions", "shuffle_options", "published"):
        if boolean_field in body and not isinstance(body[boolean_field], bool):
            return error(f"{boolean_field} must be true or false.")
    for field in ("title", "description", "kind", "exam_category", "duration_minutes", "passing_score", "attempt_limit", "shuffle_questions", "shuffle_options", "published"):
        if field in body:
            setattr(quiz, field, body[field])
    quiz.title = str(quiz.title).strip()
    quiz.description = str(quiz.description).strip()
    quiz.exam_category = str(quiz.exam_category).strip().lower()
    if (
        not quiz.title
        or len(quiz.title) > 180
        or quiz.kind not in {"quiz", "exam", "practice"}
        or quiz.exam_category not in EXAM_CATEGORIES
        or not validate_quiz_settings(quiz)
    ):
        return error("Check the title, quiz type, duration, passing score, and attempt limit.")
    db.session.commit()
    return jsonify({"quiz": serialize_quiz(quiz, True)})


@api.delete("/quizzes/<int:quiz_id>")
@admin_required
def delete_quiz(quiz_id):
    quiz = db.session.get(Quiz, quiz_id)
    if not quiz:
        return error("Quiz not found.", 404)
    if Attempt.query.filter_by(quiz_id=quiz_id).first():
        return error("This quiz has attempts and cannot be deleted. You can unpublish it instead.", 409)
    db.session.delete(quiz)
    db.session.commit()
    return jsonify({"ok": True})


@api.post("/quizzes/<int:quiz_id>/questions")
@admin_required
def add_question(quiz_id):
    quiz = db.session.get(Quiz, quiz_id)
    if not quiz:
        return error("Quiz not found.", 404)
    body = data()
    text = str(body.get("text", "")).strip()
    kind = body.get("kind", "single")
    options = body.get("options", [])
    if not text or kind not in {"single", "true_false"}:
        return error("Enter the question and choose a supported question type.")
    normalized_text = " ".join(text.casefold().split())
    if any(" ".join(question.text.casefold().split()) == normalized_text for question in quiz.questions):
        return error("This question already exists in this assessment.", 409)
    if kind == "true_false":
        options = [{"text": "True", "is_correct": body.get("correct_answer") is True}, {"text": "False", "is_correct": body.get("correct_answer") is False}]
    if not isinstance(options, list) or len(options) < 2 or len(options) > 8:
        return error("Each question needs 2–8 answer options.")
    clean_options = []
    for option in options:
        if not isinstance(option, dict):
            return error("Each answer option must be valid.")
        option_text = str(option.get("text", "")).strip()
        if not option_text or len(option_text) > 500:
            return error("Answer options must contain 1–500 characters.")
        clean_options.append((option_text, option.get("is_correct") is True))
    if sum(1 for _text, correct in clean_options if correct) != 1:
        return error("Select exactly one correct answer.")
    try:
        points = float(body.get("points", 1))
    except (TypeError, ValueError):
        return error("Points must be a positive number.")
    if not 0 < points <= 1000:
        return error("Points must be greater than 0 and no more than 1000.")
    question = Question(
        quiz_id=quiz.id,
        text=text,
        kind=kind,
        points=points,
        explanation=str(body.get("explanation", "")).strip(),
        position=len(quiz.questions),
    )
    question.options = [
        Option(text=option_text, is_correct=correct, position=index)
        for index, (option_text, correct) in enumerate(clean_options)
    ]
    db.session.add(question)
    db.session.commit()
    return jsonify({"question": serialize_quiz(quiz, True)["questions"][-1]}), 201


@api.put("/quizzes/<int:quiz_id>/questions/<int:question_id>")
@admin_required
def update_question(quiz_id, question_id):
    question = Question.query.filter_by(id=question_id, quiz_id=quiz_id).first()
    if not question:
        return error("Question not found.", 404)
    body = data()
    if "text" in body:
        text = str(body["text"]).strip()
        if not text:
            return error("Question text cannot be empty.")
        question.text = text
    if "points" in body:
        try:
            points = float(body["points"])
        except (TypeError, ValueError):
            return error("Points must be a positive number.")
        if not 0 < points <= 1000:
            return error("Points must be greater than 0 and no more than 1000.")
        question.points = points
    if "explanation" in body:
        question.explanation = str(body["explanation"]).strip()
    db.session.commit()
    return jsonify({"ok": True})


@api.delete("/quizzes/<int:quiz_id>/questions/<int:question_id>")
@admin_required
def delete_question(quiz_id, question_id):
    question = Question.query.filter_by(id=question_id, quiz_id=quiz_id).first()
    if not question:
        return error("Question not found.", 404)
    if Attempt.query.filter_by(quiz_id=quiz_id).first():
        return error("This assessment already has attempts and its questions cannot be removed.", 409)
    db.session.delete(question)
    db.session.commit()
    return jsonify({"ok": True})


@api.post("/quizzes/<int:quiz_id>/attempts")
@login_required
def start_attempt(quiz_id):
    user = current_user()
    if user.role != "student":
        return error("Student accounts are required to take quizzes.", 403)
    quiz = db.session.get(Quiz, quiz_id)
    if not quiz or not quiz.published:
        return error("Quiz not found.", 404)
    existing = Attempt.query.filter_by(user_id=user.id, quiz_id=quiz.id, status="in_progress").first()
    if existing:
        if maybe_autosubmit(existing):
            return error("Your previous attempt has expired. View your result from history.", 409)
        return jsonify({"attempt": serialize_attempt(existing)})
    completed_count = Attempt.query.filter_by(user_id=user.id, quiz_id=quiz.id).count()
    if completed_count >= quiz.attempt_limit:
        return error("You have reached the attempt limit for this assessment.", 409)
    questions = list(quiz.questions)
    if not questions:
        return error("This assessment has no questions yet.", 409)
    now = utcnow()
    attempt = Attempt(
        user_id=user.id,
        quiz_id=quiz.id,
        started_at=now,
        expires_at=now + timedelta(minutes=quiz.duration_minutes),
        max_score=sum(question.points for question in questions),
    )
    db.session.add(attempt)
    db.session.commit()
    return jsonify({"attempt": serialize_attempt(attempt)}), 201


def serialize_attempt(attempt):
    questions = list(attempt.quiz.questions)
    if attempt.quiz.shuffle_questions:
        random.Random(attempt.id).shuffle(questions)
    serialized_questions = []
    for question in questions:
        serialized = exam_question(question)
        if attempt.quiz.shuffle_options:
            random.Random(attempt.id * 100000 + question.id).shuffle(serialized["options"])
        serialized_questions.append(serialized)
    return {
        "id": attempt.id,
        "quiz": {
            "id": attempt.quiz.id,
            "title": attempt.quiz.title,
            "description": attempt.quiz.description,
            "kind": attempt.quiz.kind,
            "exam_category": attempt.quiz.exam_category,
            "passing_score": attempt.quiz.passing_score,
        },
        "started_at": iso_utc(attempt.started_at),
        "expires_at": iso_utc(attempt.expires_at),
        "status": attempt.status,
        "questions": serialized_questions,
        "answers": {
            str(answer.question_id): {
                "response": json.loads(answer.response_json),
                "marked_for_review": answer.marked_for_review,
            }
            for answer in attempt.answers
        },
    }


@api.get("/attempts/<int:attempt_id>")
@login_required
def get_attempt(attempt_id):
    attempt = get_owned_attempt(attempt_id)
    if not attempt:
        return error("Attempt not found.", 404)
    if maybe_autosubmit(attempt):
        return error("Time has expired. Your answers were submitted automatically.", 409)
    if attempt.status != "in_progress":
        return error("This attempt has already been submitted.", 409)
    return jsonify({"attempt": serialize_attempt(attempt)})


@api.put("/attempts/<int:attempt_id>/answers/<int:question_id>")
@login_required
def save_answer(attempt_id, question_id):
    attempt = get_owned_attempt(attempt_id)
    if not attempt:
        return error("Attempt not found.", 404)
    if maybe_autosubmit(attempt):
        return error("Time has expired. Your answers were submitted automatically.", 409)
    if attempt.status != "in_progress":
        return error("This attempt is already submitted.", 409)
    question = Question.query.filter_by(id=question_id, quiz_id=attempt.quiz_id).first()
    if not question:
        return error("Question not found.", 404)
    body = data()
    if "marked_for_review" in body and not isinstance(body["marked_for_review"], bool):
        return error("marked_for_review must be true or false.")
    answer = Answer.query.filter_by(attempt_id=attempt.id, question_id=question.id).first()
    if not answer:
        answer = Answer(attempt_id=attempt.id, question_id=question.id, response_json="null")
        db.session.add(answer)
    response = None
    if "response" in body:
        try:
            response = normalize_response(body["response"], question)
        except ValueError as exc:
            return error(str(exc))
        answer.response_json = json.dumps(response)
    answer.marked_for_review = bool(body.get("marked_for_review", False))
    db.session.commit()
    result = {"saved": True}
    if attempt.quiz.kind in {"quiz", "practice"} and response is not None:
        result["feedback"] = {
            "correct": grade_question(response, question) > 0,
            "correct_option_ids": [option.id for option in question.options if option.is_correct],
            "explanation": question.explanation,
        }
    return jsonify(result)


@api.post("/attempts/<int:attempt_id>/submit")
@login_required
def submit_attempt(attempt_id):
    attempt = get_owned_attempt(attempt_id)
    if not attempt:
        return error("Attempt not found.", 404)
    if maybe_autosubmit(attempt):
        return jsonify({"result": serialize_result(attempt)})
    if attempt.status != "in_progress":
        return jsonify({"result": serialize_result(attempt)})
    grade_attempt(attempt)
    return jsonify({"result": serialize_result(attempt)})


def serialize_result(attempt):
    percentage = (attempt.score / attempt.max_score * 100) if attempt.max_score else 0
    answer_map = {answer.question_id: json.loads(answer.response_json) for answer in attempt.answers}
    return {
        "id": attempt.id,
        "quiz_title": attempt.quiz.title,
        "kind": attempt.quiz.kind,
        "score": attempt.score,
        "max_score": attempt.max_score,
        "percentage": round(percentage, 1),
        "passed": percentage >= attempt.quiz.passing_score,
        "passing_score": attempt.quiz.passing_score,
        "started_at": attempt.started_at.isoformat(),
        "submitted_at": iso_utc(attempt.submitted_at) if attempt.submitted_at else None,
        "time_seconds": max(0, int((attempt.submitted_at - attempt.started_at).total_seconds())) if attempt.submitted_at else None,
        "questions": [
            {
                "id": question.id,
                "text": question.text,
                "kind": question.kind,
                "points": question.points,
                "response": answer_map.get(question.id),
                "options": [
                    {"id": option.id, "text": option.text}
                    for option in question.options
                ],
                "correct_options": [
                    {"id": option.id, "text": option.text}
                    for option in question.options
                    if option.is_correct
                ],
                "explanation": question.explanation,
            }
            for question in attempt.quiz.questions
        ],
    }


@api.get("/results")
@login_required
def result_history():
    attempts = (
        Attempt.query.filter_by(user_id=current_user().id, status="submitted")
        .order_by(Attempt.submitted_at.desc())
        .all()
    )
    return jsonify(
        {
            "results": [
                {
                    "id": attempt.id,
                    "quiz_title": attempt.quiz.title,
                    "score": attempt.score,
                    "max_score": attempt.max_score,
                    "percentage": round((attempt.score / attempt.max_score * 100), 1) if attempt.max_score else 0,
                    "submitted_at": iso_utc(attempt.submitted_at) if attempt.submitted_at else None,
                }
                for attempt in attempts
            ]
        }
    )


@api.get("/results/<int:attempt_id>")
@login_required
def result_detail(attempt_id):
    attempt = get_owned_attempt(attempt_id)
    if not attempt:
        return error("Result not found.", 404)
    if attempt.status == "in_progress":
        return error("This attempt has not been submitted.", 409)
    return jsonify({"result": serialize_result(attempt)})


@api.get("/admin/analytics")
@admin_required
def analytics():
    rows = []
    for quiz in Quiz.query.order_by(Quiz.created_at.desc()).all():
        attempts = Attempt.query.filter_by(quiz_id=quiz.id, status="submitted").all()
        records = []
        for attempt in attempts:
            student = db.session.get(User, attempt.user_id)
            records.append(
                {
                    "student": student.name if student else "Unknown",
                    "email": student.email if student else "",
                    "score": attempt.score,
                    "max_score": attempt.max_score,
                    "submitted_at": attempt.submitted_at.isoformat() if attempt.submitted_at else None,
                }
            )
        rows.append({"quiz": serialize_quiz(quiz), "attempts": records})
    return jsonify({"reports": rows})
