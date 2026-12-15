import os
from pathlib import Path

from flask import Flask, abort, jsonify, redirect, send_from_directory
from flask_cors import CORS

from config import AppConfig
from routes.chat_routes import chat_bp
from routes.setup_routes import setup_bp
from routes.work_item_routes import work_items_bp
from routes.test_plan_routes import test_plans_bp
from routes.test_suite_execution_routes import test_suite_execution_bp
from routes.test_assignment_workbook_routes import assignment_workbook_bp
from routes.logged_ado_results_routes import logged_ado_results_bp
from routes.repo_history_routes import repo_history_bp
from routes.regression_tracker_routes import regression_tracker_bp
from services.backend_revision import backend_revision
from werkzeug.exceptions import HTTPException

ROOT_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIR = ROOT_DIR / "frontend"


def create_app() -> Flask:
    app = Flask(__name__, static_folder=None)
    # Capture once: hashing on each health request would incorrectly claim that
    # an old Python process had loaded code subsequently pulled onto disk.
    loaded_revision = backend_revision(ROOT_DIR)
    instance_id = os.getenv("ADO_BACKEND_INSTANCE_ID", "")
    CORS(app, resources={r"/api/*": {"origins": "*"}})

    app.register_blueprint(setup_bp)
    app.register_blueprint(work_items_bp)
    app.register_blueprint(chat_bp)
    app.register_blueprint(test_plans_bp)
    app.register_blueprint(test_suite_execution_bp)
    app.register_blueprint(assignment_workbook_bp)
    app.register_blueprint(logged_ado_results_bp)
    app.register_blueprint(repo_history_bp)
    app.register_blueprint(regression_tracker_bp)

    @app.get("/api/health")
    def health():
        return jsonify({"status": "ok", "backendRevision": loaded_revision,
                        "instanceId": instance_id, "pid": os.getpid()})

    @app.after_request
    def avoid_stale_application_files(response):
        response.headers["Cache-Control"] = "no-store"
        return response

    @app.get("/")
    def index():
        return send_from_directory(FRONTEND_DIR, "index.html")

    @app.get("/restart/<launch_id>")
    def restart_landing(launch_id):
        if not instance_id or launch_id != instance_id:
            abort(404)
        response = redirect("/")
        response.headers["Clear-Site-Data"] = '"cache"'
        return response

    @app.get("/<path:path>")
    def frontend(path: str):
        return send_from_directory(FRONTEND_DIR, path)

    @app.errorhandler(RuntimeError)
    def runtime_error(error: RuntimeError):
        return jsonify({"error": str(error)}), 400

    @app.errorhandler(ValueError)
    def value_error(error: ValueError):
        return jsonify({"error": str(error)}), 400

    @app.errorhandler(Exception)
    def unhandled_error(error: Exception):
        if isinstance(error, HTTPException):
            return jsonify({"error": error.description}), error.code
        return jsonify({"error": str(error)}), 500

    return app


if __name__ == "__main__":
    config = AppConfig.from_env()
    app = create_app()
    app.run(
        host=config.flask_host,
        port=config.flask_port,
        debug=config.flask_debug,
    )
