import threading

import gradio as gr

from dostgpt.pipeline import ask, reset_memory


def respond(message, history):
    return ask(message)


def shutdown():
    # Close the server a moment after returning, so this response
    # reaches the browser before the process actually exits.
    threading.Timer(1.0, demo.close).start()
    return "Shutting down DOST-GPT — you can close this tab."


with gr.Blocks(title="DOST-GPT") as demo:
    gr.Markdown(
        """
# 🎓 DOST-GPT

Your AI assistant for DOST-SEI Scholarships.
"""
    )

    chatbot = gr.ChatInterface(
        fn=respond,
        examples=[
            "Who can apply?",
            "How do I apply?",
            "What are the scholarship benefits?",
            "What documents are required?",
            "When is the application deadline?",
        ],
    )

    with gr.Row():
        shutdown_btn = gr.Button("Shut down", variant="stop")
        shutdown_status = gr.Textbox(label="", show_label=False, interactive=False)

    shutdown_btn.click(fn=shutdown, outputs=shutdown_status)