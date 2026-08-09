from dostgpt.config import settings
from dostgpt.generation.llm import generate_response
from dostgpt.generation.prompt import build_prompt
from dostgpt.memory.conversation import ConversationMemory
from dostgpt.retrieval.reranker import rerank
from dostgpt.retrieval.vectorstore import query_candidates

memory = ConversationMemory(max_turns=settings.max_memory_turns)

def ask(question: str) -> str:
    if not question.strip():
        return "Please enter a question."

    candidates = query_candidates(question, k=settings.top_k_candidates)
    filtered = [c for c in candidates if c["distance"] <= settings.max_distance]
    if not filtered:
        filtered = candidates

    top_chunks = rerank(question, filtered, top_n=settings.top_k_final)
    system_prompt = build_prompt(top_chunks)

    answer = generate_response(system_prompt, memory.get_messages(), question)

    memory.add("user", question)
    memory.add("assistant", answer)

    return answer

def reset_memory():
    memory.clear()