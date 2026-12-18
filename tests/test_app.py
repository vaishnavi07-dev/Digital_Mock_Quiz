import json
import unittest
from datetime import timedelta

from werkzeug.security import generate_password_hash

from app import create_app, db
from app.models import Answer, Attempt, Option, Question, Quiz, User, utcnow


class MockExamApiTests(unittest.TestCase):
    def setUp(self):
        self.app = create_app(
            {
                "TESTING": True,
                "SECRET_KEY": "test-key",
                "SQLALCHEMY_DATABASE_URI": "sqlite://",
                "SESSION_COOKIE_SECURE": False,
            }
        )
        self.context = self.app.app_context()
        self.context.push()
        db.create_all()
        self.admin = User(
            name="Teacher",
            email="teacher@example.com",
            password_hash=generate_password_hash("teacher-password"),
            role="admin",
        )
        self.student = User(
            name="Learner",
            email="learner@example.com",
            password_hash=generate_password_hash("student-password"),
            role="student",
        )
        db.session.add_all([self.admin, self.student])
        db.session.commit()
        self.client = self.app.test_client()
        self.quiz = Quiz(
            title="Science check",
            description="A short test",
            kind="exam",
            duration_minutes=30,
            passing_score=50,
            attempt_limit=2,
            published=True,
            created_by=self.admin.id,
        )
        question = Question(text="Which is a star?", kind="single", points=2, position=0)
        question.options = [
            Option(text="The Sun", is_correct=True, position=0),
            Option(text="The Moon", is_correct=False, position=1),
        ]
        self.quiz.questions.append(question)
        db.session.add(self.quiz)
        db.session.commit()

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.context.pop()

    def csrf(self):
        return self.client.get("/api/me").get_json()["csrf_token"]

    def login(self, email, password):
        response = self.client.post(
            "/api/auth/login",
            json={"email": email, "password": password},
            headers={"X-CSRF-Token": self.csrf()},
        )
        self.assertEqual(response.status_code, 200)
        return self.csrf()

    def test_registration_never_accepts_an_admin_role(self):
        response = self.client.post(
            "/api/auth/register",
            json={
                "name": "New student",
                "email": "new@example.com",
                "password": "long-enough-password",
                "role": "admin",
            },
            headers={"X-CSRF-Token": self.csrf()},
        )
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.get_json()["user"]["role"], "student")

    def test_admin_can_create_practice_assessment_for_exam_category(self):
        token = self.login("teacher@example.com", "teacher-password")
        response = self.client.post(
            "/api/quizzes",
            json={
                "title": "SSC practice set",
                "kind": "practice",
                "exam_category": "ssc",
                "duration_minutes": 20,
                "passing_score": 60,
                "attempt_limit": 1,
            },
            headers={"X-CSRF-Token": token},
        )
        self.assertEqual(response.status_code, 201)
        quiz = response.get_json()["quiz"]
        self.assertEqual(quiz["kind"], "practice")
        self.assertEqual(quiz["exam_category"], "ssc")

    def test_duplicate_question_text_is_rejected_in_one_assessment(self):
        token = self.login("teacher@example.com", "teacher-password")
        body = {
            "text": "Which planet is known as the Red Planet?",
            "kind": "single",
            "points": 1,
            "options": [
                {"text": "Mars", "is_correct": True},
                {"text": "Venus", "is_correct": False},
            ],
        }
        first = self.client.post(
            f"/api/quizzes/{self.quiz.id}/questions",
            json=body,
            headers={"X-CSRF-Token": token},
        )
        duplicate = self.client.post(
            f"/api/quizzes/{self.quiz.id}/questions",
            json={**body, "text": "  Which   planet is known as the Red Planet? "},
            headers={"X-CSRF-Token": token},
        )
        self.assertEqual(first.status_code, 201)
        self.assertEqual(duplicate.status_code, 409)

    def test_attempt_hides_answer_key_and_server_grades_submission(self):
        token = self.login("learner@example.com", "student-password")
        start = self.client.post(
            f"/api/quizzes/{self.quiz.id}/attempts",
            headers={"X-CSRF-Token": token},
        )
        self.assertEqual(start.status_code, 201)
        attempt = start.get_json()["attempt"]
        self.assertIn("+00:00", attempt["expires_at"])
        question = attempt["questions"][0]
        self.assertNotIn("is_correct", question["options"][0])

        save = self.client.put(
            f"/api/attempts/{attempt['id']}/answers/{question['id']}",
            json={"response": question["options"][0]["id"]},
            headers={"X-CSRF-Token": token},
        )
        self.assertEqual(save.status_code, 200)
        submitted = self.client.post(
            f"/api/attempts/{attempt['id']}/submit",
            headers={"X-CSRF-Token": token},
        )
        result = submitted.get_json()["result"]
        self.assertEqual(result["score"], 2)
        self.assertEqual(result["max_score"], 2)
        self.assertTrue(result["passed"])
        self.assertEqual(result["questions"][0]["response"], question["options"][0]["id"])

    def test_true_false_and_mark_for_review_without_answer(self):
        question = Question(text="The Earth orbits the Sun.", kind="true_false", points=2, position=1)
        question.options = [
            Option(text="True", is_correct=True, position=0),
            Option(text="False", is_correct=False, position=1),
        ]
        self.quiz.questions.append(question)
        db.session.commit()
        token = self.login("learner@example.com", "student-password")
        attempt = self.client.post(
            f"/api/quizzes/{self.quiz.id}/attempts",
            headers={"X-CSRF-Token": token},
        ).get_json()["attempt"]

        review = self.client.put(
            f"/api/attempts/{attempt['id']}/answers/{question.id}",
            json={"marked_for_review": True},
            headers={"X-CSRF-Token": token},
        )
        self.assertEqual(review.status_code, 200)
        answer = self.client.put(
            f"/api/attempts/{attempt['id']}/answers/{question.id}",
            json={"response": True, "marked_for_review": False},
            headers={"X-CSRF-Token": token},
        )
        self.assertEqual(answer.status_code, 200)

        submitted = self.client.post(
            f"/api/attempts/{attempt['id']}/submit",
            headers={"X-CSRF-Token": token},
        )
        self.assertEqual(submitted.get_json()["result"]["score"], 2)
        self.assertEqual(submitted.get_json()["result"]["max_score"], 4)

    def test_expired_attempt_is_graded_and_answers_after_expiry_are_rejected(self):
        self.login("learner@example.com", "student-password")
        attempt = Attempt(
            user_id=self.student.id,
            quiz_id=self.quiz.id,
            started_at=utcnow() - timedelta(minutes=31),
            expires_at=utcnow() - timedelta(minutes=1),
            max_score=2,
        )
        db.session.add(attempt)
        db.session.flush()
        db.session.add(Answer(attempt_id=attempt.id, question_id=self.quiz.questions[0].id, response_json=json.dumps(1)))
        db.session.commit()

        response = self.client.get(f"/api/attempts/{attempt.id}")
        self.assertEqual(response.status_code, 409)
        self.assertEqual(attempt.status, "submitted")
        self.assertEqual(attempt.score, 2)

    def test_attempt_belongs_only_to_its_student(self):
        token = self.login("learner@example.com", "student-password")
        attempt = self.client.post(
            f"/api/quizzes/{self.quiz.id}/attempts",
            headers={"X-CSRF-Token": token},
        ).get_json()["attempt"]
        self.client.post("/api/auth/logout", headers={"X-CSRF-Token": token})
        token = self.login("teacher@example.com", "teacher-password")
        response = self.client.get(f"/api/attempts/{attempt['id']}")
        self.assertEqual(response.status_code, 404)

    def test_mutations_require_a_session_csrf_token(self):
        response = self.client.post("/api/auth/register", json={"name": "A", "email": "a@b.co", "password": "password"})
        self.assertEqual(response.status_code, 403)


if __name__ == "__main__":
    unittest.main()
