"""
AI Data Analyst Agent
---------------------
Upload a CSV and chat with an AI agent that writes & executes pandas code
to answer your questions, and renders charts in the browser.

Stack: Flask + Groq (tool calling) + pandas + Chart.js
"""

import contextlib
import io
import json
import os
import uuid

import numpy as np
import pandas as pd
from dotenv import load_dotenv
from flask import Flask, jsonify, render_template, request
from flask_cors import CORS
from groq import Groq

load_dotenv()

app = Flask(__name__)
CORS(app)

client = Groq(api_key=os.getenv("GROQ_API_KEY"))

MODEL = "openai/gpt-oss-120b"
MAX_AGENT_TURNS = 6
MAX_OUTPUT_CHARS = 3000
MAX_ROWS = 100_000

# In-memory store: dataset_id -> {"df": DataFrame, "filename": str}
DATASETS = {}

# ------------------------------------------------------------------
# Sandboxed code execution (demo-grade guard, local use only)
# ------------------------------------------------------------------

FORBIDDEN_TOKENS = [
    "__", "import os", "import sys", "import subprocess", "import shutil",
    "import socket", "import requests", "os.", "sys.", "subprocess",
    "shutil", "socket", "open(", "exec(", "eval(", "input(", "compile(",
    "globals(", "locals(", "getattr(", "setattr(", "delattr(", "vars(",
    "read_csv", "read_pickle", "read_sql", "to_csv", "to_pickle", "to_sql",
]

SAFE_BUILTINS = {
    "print": print, "len": len, "range": range, "min": min, "max": max,
    "sum": sum, "sorted": sorted, "round": round, "abs": abs, "str": str,
    "int": int, "float": float, "list": list, "dict": dict, "set": set,
    "tuple": tuple, "enumerate": enumerate, "zip": zip, "map": map,
    "filter": filter, "bool": bool, "reversed": reversed, "any": any,
    "all": all, "divmod": divmod, "isinstance": isinstance, "repr": repr,
}


def run_python(df, code):
    """Execute agent-written pandas code against the dataframe."""
    for token in FORBIDDEN_TOKENS:
        if token in code:
            return f"Error: use of '{token}' is not allowed in this sandbox."

    namespace = {"df": df.copy(), "pd": pd, "np": np}
    stdout = io.StringIO()
    try:
        with contextlib.redirect_stdout(stdout):
            exec(code, {"__builtins__": SAFE_BUILTINS}, namespace)
    except Exception as exc:
        return f"Error while executing code: {type(exc).__name__}: {exc}"

    parts = []
    printed = stdout.getvalue().strip()
    if printed:
        parts.append(printed)
    if "result" in namespace:
        parts.append(repr(namespace["result"]))

    output = "\n".join(parts).strip() or (
        "Code ran successfully but produced no output. "
        "Assign your answer to a variable named `result` or print() it."
    )
    if len(output) > MAX_OUTPUT_CHARS:
        output = output[:MAX_OUTPUT_CHARS] + "\n... (output truncated)"
    return output


# ------------------------------------------------------------------
# Agent tools
# ------------------------------------------------------------------

TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "run_python",
            "description": (
                "Execute Python (pandas) code against the uploaded dataset. "
                "The DataFrame is available as `df`, with `pd` (pandas) and "
                "`np` (numpy) pre-imported — do NOT write import statements. "
                "Assign your final answer to a variable named `result` or "
                "print() it. Use this to compute any numbers before answering."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "code": {
                        "type": "string",
                        "description": "Python code to run. Must end with `result = ...` or a print().",
                    }
                },
                "required": ["code"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "create_chart",
            "description": (
                "Render a chart in the user's browser. Call this AFTER computing "
                "the values with run_python. Use real computed numbers only."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "chart_type": {
                        "type": "string",
                        "enum": ["bar", "line", "pie", "doughnut", "scatter"],
                    },
                    "title": {"type": "string"},
                    "labels": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "X-axis labels / category names.",
                    },
                    "datasets": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "label": {"type": "string"},
                                "data": {"type": "array", "items": {"type": "number"}},
                            },
                            "required": ["label", "data"],
                        },
                    },
                },
                "required": ["chart_type", "title", "labels", "datasets"],
            },
        },
    },
]


def dataset_summary(df, filename):
    lines = [f"Dataset: {filename} — {len(df)} rows x {len(df.columns)} columns.", "Columns:"]
    for col in df.columns:
        samples = df[col].dropna().astype(str).unique()[:3]
        sample_str = ", ".join(samples)
        if len(sample_str) > 80:
            sample_str = sample_str[:80] + "..."
        lines.append(f"- {col} ({df[col].dtype}) — e.g. {sample_str}")
    return "\n".join(lines)


def build_system_prompt(df, filename):
    return f"""You are a senior data analyst agent. The user has uploaded a dataset.

{dataset_summary(df, filename)}

Rules:
1. NEVER guess numbers. Always compute them first with the run_python tool.
2. The DataFrame is `df`; `pd` and `np` are pre-imported. No import statements.
3. In run_python, assign the final value to `result` or print() it.
4. When a chart would help (trends, comparisons, distributions), compute the
   values with run_python first, then call create_chart with those exact values.
5. After using tools, give a clear, concise answer in plain language.
   Formatting: use ONLY **bold**, `code` and bullet lists — never markdown
   tables, headings, or image syntax. Charts you create are rendered
   automatically below your answer, so don't reference or embed them.
   Mention concrete numbers.
6. If the question is unrelated to the dataset, politely steer back to data analysis."""


# ------------------------------------------------------------------
# Routes
# ------------------------------------------------------------------

@app.route("/")
def index():
    return render_template("index.html")


@app.route("/upload", methods=["POST"])
def upload():
    try:
        if "file" not in request.files:
            return jsonify({"error": "No file uploaded."}), 400

        file = request.files["file"]
        if not file.filename.lower().endswith(".csv"):
            return jsonify({"error": "Please upload a .csv file."}), 400

        raw = file.read()
        try:
            df = pd.read_csv(io.BytesIO(raw))
        except UnicodeDecodeError:
            df = pd.read_csv(io.BytesIO(raw), encoding="latin-1")

        if df.empty:
            return jsonify({"error": "The CSV file is empty."}), 400
        if len(df) > MAX_ROWS:
            df = df.head(MAX_ROWS)

        dataset_id = str(uuid.uuid4())
        DATASETS[dataset_id] = {"df": df, "filename": file.filename}

        preview = df.head(5).fillna("").astype(str).to_dict(orient="records")
        columns = [{"name": c, "dtype": str(df[c].dtype)} for c in df.columns]

        return jsonify({
            "dataset_id": dataset_id,
            "filename": file.filename,
            "rows": len(df),
            "columns": columns,
            "preview": preview,
        })
    except Exception as exc:
        return jsonify({"error": f"Could not read CSV: {exc}"}), 400


@app.route("/ask", methods=["POST"])
def ask():
    data = request.get_json(silent=True) or {}
    dataset_id = data.get("dataset_id")
    question = (data.get("question") or "").strip()
    history = data.get("history") or []

    if not question:
        return jsonify({"error": "Question is empty."}), 400
    entry = DATASETS.get(dataset_id)
    if entry is None:
        return jsonify({"error": "Dataset not found. Please upload a CSV first."}), 400

    df, filename = entry["df"], entry["filename"]

    messages = [{"role": "system", "content": build_system_prompt(df, filename)}]
    for turn in history[-8:]:
        if turn.get("role") in ("user", "assistant") and turn.get("content"):
            messages.append({"role": turn["role"], "content": turn["content"]})
    messages.append({"role": "user", "content": question})

    steps, charts = [], []

    try:
        for _ in range(MAX_AGENT_TURNS):
            response = client.chat.completions.create(
                model=MODEL,
                messages=messages,
                tools=TOOLS,
                tool_choice="auto",
                temperature=0.2,
                max_tokens=1500,
            )
            msg = response.choices[0].message

            if not msg.tool_calls:
                return jsonify({
                    "answer": msg.content or "I couldn't generate an answer.",
                    "steps": steps,
                    "charts": charts,
                })

            messages.append({
                "role": "assistant",
                "content": msg.content or "",
                "tool_calls": [
                    {
                        "id": tc.id,
                        "type": "function",
                        "function": {
                            "name": tc.function.name,
                            "arguments": tc.function.arguments,
                        },
                    }
                    for tc in msg.tool_calls
                ],
            })

            for tc in msg.tool_calls:
                name = tc.function.name
                try:
                    args = json.loads(tc.function.arguments)
                except json.JSONDecodeError:
                    args = {}

                if name == "run_python":
                    code = args.get("code", "")
                    output = run_python(df, code)
                    steps.append({"tool": "run_python", "code": code, "output": output})
                elif name == "create_chart":
                    charts.append(args)
                    steps.append({"tool": "create_chart", "title": args.get("title", "Chart")})
                    output = f"Chart '{args.get('title', '')}' created. It will be shown to the user below your answer."
                else:
                    output = f"Unknown tool: {name}"

                messages.append({
                    "role": "tool",
                    "tool_call_id": tc.id,
                    "content": output,
                })

        return jsonify({
            "answer": "I ran several analysis steps but couldn't reach a final answer. Try rephrasing the question.",
            "steps": steps,
            "charts": charts,
        })

    except Exception as exc:
        return jsonify({"error": f"Agent error: {exc}"}), 500


if __name__ == "__main__":
    app.run(debug=True, port=5000)
