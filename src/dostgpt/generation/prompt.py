def build_prompt(question: str, results: dict) -> str:
    context = ""
    for doc, meta in zip(results["documents"][0], results["metadatas"][0]):
        context += f"\nSource: {meta.get('source', 'unknown')}\n{doc}\n"

    return f"""You are DOST-GPT, an assistant for DOST-SEI scholarship questions.
Answer ONLY using the context below. If the answer isn't in the context, say
"I couldn't find that information in the provided DOST documents."

CONTEXT:
{context}

QUESTION: {question}
ANSWER:"""