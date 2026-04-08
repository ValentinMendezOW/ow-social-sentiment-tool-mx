from .gpt_config import azure_word_embedding
from . import gpt_tools

# Initialize the GPT client
client = gpt_tools.get_client(azure_word_embedding)
model = azure_word_embedding['deployment']

# Get embeddings
def get_embedding(text):
    
    response = client.embeddings.create(
        model=model,
        input=text
    )

    return response.data[0].embedding

def get_embedding_list(text_list):
    response = client.embeddings.create(
        model=model,
        input=text_list
    )

    return [item.embedding for item in response.data]
