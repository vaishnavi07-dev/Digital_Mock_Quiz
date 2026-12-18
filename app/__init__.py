import os
from datetime import datetime, timezone

import click
from flask import Flask, jsonify, request, session
from flask_sqlalchemy import SQLAlchemy
from sqlalchemy import inspect, text
from werkzeug.security import generate_password_hash

db = SQLAlchemy()


def create_app(test_config=None):
    app = Flask(__name__, instance_relative_config=True)
    os.makedirs(app.instance_path, exist_ok=True)
    app.config.from_mapping(
        SECRET_KEY=os.environ.get("SECRET_KEY", "dev-only-change-me"),
        SQLALCHEMY_DATABASE_URI=os.environ.get(
            "DATABASE_URL",
            "sqlite:///" + os.path.join(app.instance_path, "mock_exam.sqlite").replace("\\", "/"),
        ),
        SQLALCHEMY_TRACK_MODIFICATIONS=False,
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Lax",
        SESSION_COOKIE_SECURE=os.environ.get("FLASK_ENV") == "production",
        DEBUG=os.environ.get("FLASK_DEBUG") == "1",
        JSON_SORT_KEYS=False,
    )
    if test_config:
        app.config.update(test_config)

    db.init_app(app)

    with app.app_context():
        inspector = inspect(db.engine)
        if inspector.has_table("quiz"):
            columns = {column["name"] for column in inspector.get_columns("quiz")}
            if "exam_category" not in columns:
                db.session.execute(
                    text(
                        "ALTER TABLE quiz ADD COLUMN exam_category "
                        "VARCHAR(50) NOT NULL DEFAULT 'general'"
                    )
                )
                db.session.commit()

    from app.api import api
    from app.models import User

    app.register_blueprint(api, url_prefix="/api")

    @app.get("/")
    def index():
        return app.send_static_file("index.html")

    @app.before_request
    def csrf_protection():
        if request.method in {"POST", "PUT", "PATCH", "DELETE"} and request.path.startswith("/api/"):
            expected = session.get("csrf_token")
            supplied = request.headers.get("X-CSRF-Token")
            if not expected or not supplied or expected != supplied:
                return jsonify({"error": "Your session token is invalid. Refresh and try again."}), 403

    @app.errorhandler(404)
    def not_found(_error):
        if request.path.startswith("/api/"):
            return jsonify({"error": "Not found."}), 404
        return "Not found.", 404

    @app.cli.command("init-db")
    def init_db():
        """Create database tables."""
        with app.app_context():
            db.create_all()
        click.echo("Database tables are ready.")

    @app.cli.command("create-admin")
    @click.option("--name", prompt=True)
    @click.option("--email", prompt=True)
    @click.password_option()
    def create_admin(name, email, password):
        """Create an administrator account without exposing role selection publicly."""
        with app.app_context():
            if User.query.filter_by(email=email.strip().lower()).first():
                raise click.ClickException("An account with that email already exists.")
            user = User(
                name=name.strip(),
                email=email.strip().lower(),
                password_hash=generate_password_hash(password),
                role="admin",
                created_at=datetime.now(timezone.utc),
            )
            db.session.add(user)
            db.session.commit()
        click.echo("Administrator account created.")

    return app
