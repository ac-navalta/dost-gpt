class ConversationMemory:
    def __init__(self, max_turns: int = 3):
        self.max_messages = max_turns * 2  # each turn = 1 user + 1 assistant message
        self.messages = []

    def add(self, role: str, content: str):
        self.messages.append({"role": role, "content": content})
        if len(self.messages) > self.max_messages:
            self.messages = self.messages[-self.max_messages:]

    def get_messages(self) -> list[dict]:
        return self.messages

    def clear(self):
        self.messages.clear()