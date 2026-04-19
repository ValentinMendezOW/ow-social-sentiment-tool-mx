# Copy this file to gpt_config.py and fill in your Azure OpenAI credentials.
# gpt_config.py is gitignored and should never be committed.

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

azure_api_5_mini = {
    "api_type": "azure",
    "api_base": "https://your-resource.openai.azure.com/",
    "api_version": "2025-01-01-preview",
    "api_key": "YOUR_API_KEY_HERE",
    "deployment": "gpt-5-mini",
    "url": "https://your-resource.openai.azure.com/openai/deployments/gpt-5-mini/chat/completions?api-version=2025-01-01-preview"
}

azure_api_5_4_mini = {
    "api_type": "azure",
    "api_base": "https://your-resource.openai.azure.com/",
    "api_version": "2025-01-01-preview",
    "api_key": "YOUR_API_KEY_HERE",
    "deployment": "gpt-5.4-mini",
    "url": "https://your-resource.openai.azure.com/openai/deployments/gpt-5.4-mini/chat/completions?api-version=2025-01-01-preview"
}

azure_api_5_4 = {
    "api_type": "azure",
    "api_base": "https://your-resource.openai.azure.com/",
    "api_version": "2025-01-01-preview",
    "api_key": "YOUR_API_KEY_HERE",
    "deployment": "gpt-5.4",
    "url": "https://your-resource.openai.azure.com/openai/deployments/gpt-5.4/chat/completions?api-version=2025-01-01-preview"
}

azure_api_5 = {
    "api_type": "azure",
    "api_base": "https://your-resource.openai.azure.com/",
    "api_version": "2025-01-01-preview",
    "api_key": "YOUR_API_KEY_HERE",
    "deployment": "gpt-5.1",
    "url": "https://your-resource.openai.azure.com/openai/deployments/gpt-5.1/chat/completions?api-version=2025-01-01-preview"
}

azure_word_embedding = {
    "api_type": "azure",
    "api_base": "https://your-training-resource.openai.azure.com/",
    "api_version": "2023-05-15",
    "api_key": "YOUR_API_KEY_HERE",
    "deployment": "text-embedding-ada-002",
    "url": "https://your-training-resource.openai.azure.com/openai/deployments/text-embedding-ada-002/embeddings?api-version=2023-05-15"
}
