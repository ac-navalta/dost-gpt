from dostgpt.logging_config import setup_logging

if __name__ == "__main__":
    setup_logging()
    # Imported after logging is configured: importing the UI loads the
    # reranker model and Gemini client, and their log lines should be formatted.
    from ui.app import demo

    demo.launch()
