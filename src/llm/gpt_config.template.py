"""
Safe template for Azure OpenAI configuration.

This file contains placeholder values only — NO SECRETS. Copy one of the
committed example files (for example: `gpt_config.example.py`) to
`gpt_config.py` in the same folder and fill in your real endpoint and key.

Keep real credentials out of version control. The project expects
`src/llm/gpt_config.py` to be present locally (it should be gitignored).

Disclaimer: This tool is still somewhat fragile and experimental. Expect
edge-cases and occasional failures; please report reproducible bugs.
"""

azure_api = {
    "api_type": "azure",
    "api_base": "https://your-resource.openai.azure.com/",
    "api_version": "2025-01-01-preview",
    "api_key": "YOUR_API_KEY_HERE",
    "deployment": "gpt-4.1",
    "url": "https://your-resource.openai.azure.com/openai/deployments/gpt-4.1/chat/completions?api-version=2025-01-01-preview"
}

azure_api_mini = {
    "api_type": "azure",
    "api_base": "https://your-resource.openai.azure.com/",
    "api_version": "2025-01-01-preview",
    "api_key": "YOUR_API_KEY_HERE",
    "deployment": "gpt-4.1-mini",
    "url": "https://your-resource.openai.azure.com/openai/deployments/gpt-4.1-mini/chat/completions?api-version=2025-01-01-preview"
}

azure_api_nano = {
    "api_type": "azure",
    "api_base": "https://your-resource.openai.azure.com/",
    "api_version": "2025-01-01-preview",
    "api_key": "YOUR_API_KEY_HERE",
    "deployment": "gpt-4.1-nano",
    "url": "https://your-resource.openai.azure.com/openai/deployments/gpt-4.1-nano/chat/completions?api-version=2025-01-01-preview"
}

azure_word_embedding = {
    "api_type": "azure",
    "api_base": "https://your-training-resource.openai.azure.com/",
    "api_version": "2023-05-15",
    "api_key": "YOUR_API_KEY_HERE",
    "deployment": "text-embedding-ada-002",
    "url": "https://your-training-resource.openai.azure.com/openai/deployments/text-embedding-ada-002/embeddings?api-version=2023-05-15"
}
