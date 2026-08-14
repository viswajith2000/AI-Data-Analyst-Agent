# AI Data Analyst Agent

Upload any CSV and chat with an AI **agent** that analyzes it like a real data analyst:
it writes pandas code, executes it, and answers with real computed numbers and charts —
no guessing, no hallucinated statistics.

**Project 5** of my weekly AI project series on LinkedIn.

## How it works (the agent loop)

1. You ask a question in plain English.
2. The LLM (Groq `openai/gpt-oss-120b`) decides it needs data → calls the `run_python` tool.
3. Flask executes the generated pandas code in a sandboxed namespace.
4. The real output is fed back to the model.
5. If a chart helps, the model calls the `create_chart` tool → rendered with Chart.js in the browser.
6. The model writes the final answer using the actual computed values.

You can expand each "🔧 Step" in the UI to see exactly what code the agent wrote and ran.

## Stack

- **Flask** + HTML/CSS/JS (no frontend framework)
- **Groq** tool calling (`openai/gpt-oss-120b`)
- **pandas / numpy** for execution
- **Chart.js** for charts

## Run it

```bash
pip install -r requirements.txt
```

Add your Groq API key to `.env`:

```
GROQ_API_KEY=gsk_...
```

Start the app:

```bash
python app.py
```

Open http://127.0.0.1:5000 and upload a CSV — try `data/sample_sales.csv`.

### Demo questions to try

- "Which month had the highest revenue? Show a chart."
- "Compare Electronics vs Furniture revenue by region."
- "What's the best-selling product by units? Pie chart please."
- "Is revenue trending up or down over the year?"

## Note on the sandbox

Generated code runs through a token blocklist + restricted builtins. That's fine for a
local demo, but **not** production-grade isolation — for production you'd run the code
in a subprocess/container (e.g. Docker, gVisor) with resource limits.
