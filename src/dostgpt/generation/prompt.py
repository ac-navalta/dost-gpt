def build_prompt(question: str, candidates: list[dict]) -> str:
    context = ""
    for c in candidates:
        source = c["metadata"].get("source", "unknown")
        context += f"\nSource: {source}\n{c['text']}\n"

    return f"""You are DOST-GPT, an assistant for DOST-SEI scholarship questions.
Answer ONLY using the context below. If the answer isn't in the context, say
"I couldn't find that information in the provided DOST documents."

CONTEXT:
{context}

QUESTION: {question}
ANSWER:"""