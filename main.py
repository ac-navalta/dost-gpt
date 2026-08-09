# main.py
from dostgpt.logging_config import setup_logging
from ui.app import demo

if __name__ == "__main__":
    setup_logging()
    demo.launch()