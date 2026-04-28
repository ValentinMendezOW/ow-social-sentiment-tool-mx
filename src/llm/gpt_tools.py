import openai
import json
from tqdm import tqdm

try:
    import truststore
    truststore.inject_into_ssl()
except Exception:
    pass

def get_client(azure_api):
    if azure_api.get("api_type") == "openai":
        return openai.OpenAI(api_key=azure_api["api_key"])

    client = openai.AzureOpenAI(
        azure_endpoint = azure_api['api_base'],
        api_key = azure_api['api_key'],  
        api_version = azure_api['api_version']
    )
    return client

def run_gpt(client, model_name, messages, tools=None,
            response_type="text", seed=10000, temperature=0, max_tokens=None, 
            top_p=1, frequency_penalty=0, presence_penalty=0, max_tries=3, reasoning_effort='low', debug=False):
    """
    Sends a request to a GPT model and retries if it fails.
    Parameters:
    client (object): The client object to interact with the GPT model.
    model_name (str): The name of the GPT model to use.
    messages (list): A list of messages to send to the GPT model.
    response_type (str, optional): The type of response expected ("text", "json", or bespoke). Default is "text".
    seed (int, optional): The seed value for random number generation. Default is 10000.
    temperature (float, optional): Sampling temperature. Default is 0.
    max_tokens (int, optional): The maximum number of tokens to generate. Default is None.
    top_p (float, optional): Nucleus sampling probability. Default is 1.
    frequency_penalty (float, optional): Frequency penalty. Default is 0.
    presence_penalty (float, optional): Presence penalty. Default is 0.
    max_tries (int, optional): The maximum number of attempts to get a response. Default is 3.
    debug (bool, optional): If True, prints debug information. Default is False.
    Returns:
    str: The content of the response from the GPT model, or None if it fails.
    """

    tries = 0
    has_response = False
    output = None  # Initialize to None in case all attempts fail
    
    if response_type == "text":
        response_format = None
    elif response_type == "json":
        response_format = { "type": "json_object" }
    else:
        response_format = response_type
    
    while (not has_response) and tries < max_tries:
        try:
            tries += 1
            
            if debug: print(f"Sending to GPT: Attempt {tries} of {max_tries}")

            if "gpt-5" in model_name:
                response = client.chat.completions.create(
                    model=model_name,
                    response_format=response_format,
                    messages=messages,
                    temperature=1, # GPT 5 only allows temperature = 1
                    max_completion_tokens=max_tokens,
                    top_p=top_p,
                    frequency_penalty=frequency_penalty,
                    presence_penalty=presence_penalty,
                    seed=seed,
                    tools=tools,
                    reasoning_effort=reasoning_effort
                )
            else:

                response = client.chat.completions.create(
                    model=model_name,
                    response_format=response_format,
                    messages=messages,
                    temperature=temperature,
                    max_tokens=max_tokens,
                    top_p=top_p,
                    frequency_penalty=frequency_penalty,
                    presence_penalty=presence_penalty,
                    seed=seed,
                    tools=tools
                )

            response = response.to_dict()
            if tools:
                output = response['choices'][0]['message']['tool_calls']
            else:
                output = response['choices'][0]['message']['content']
                # Check if output was truncated due to max token limit
                finish_reason = response['choices'][0].get('finish_reason', '')
                if finish_reason == 'length':
                    output = json.dumps({
                        "error": "Output truncated: response hit max token limit",
                        "finish_reason": "length",
                        "partial_content": output or ""
                    })
                    if debug: print(f"WARNING: Output truncated (finish_reason=length)")
            if debug: print("Successfully got output")

            has_response = True
        except Exception as e:
            if tries < max_tries:
                print(f"Failed with error message {str(e)}. Trying again")
            else:
                print(f"Failed with error message {str(e)}. Max tries reached")

            # Print full traceback if debug is on
            if debug:
                import traceback
                print(f"Full traceback:")
                traceback.print_exc()

            # On final failure, return a structured error payload so callers can inspect why
            if tries >= max_tries:
                try:
                    output = json.dumps({"error": str(e)})
                except Exception:
                    output = f"ERROR: {str(e)}"
                has_response = True
    
    if debug and output is None:
        print(f"WARNING: run_gpt returning None after {tries} attempts")
    
    return output


import concurrent.futures

def parallel_run_gpt(client, model_name, messages_list, tools=None,
                     response_type="text", seed=10000, temperature=0, max_tokens=None, 
                     top_p=1, frequency_penalty=0, presence_penalty=0, max_tries=3, debug=False, reasoning_effort='low', max_workers=10):
    """
    Runs GPT model in parallel for a list of messages using a ThreadPoolExecutor.
    Args:
        client: The client object to interact with the GPT model.
        model_name (str, optional): The name of the GPT model to use. Defaults to 'gpt-4o-new'.
        messages_list (list): A list of messages to be processed by the GPT model.
        response_type (str, optional): The type of response expected ('text', 'json', or 'bespoke'). Defaults to "text".
        seed (int, optional): The seed for random number generation. Defaults to 10000.
        temperature (float, optional): The temperature for the GPT model. Defaults to 0.
        max_tokens (int, optional): The maximum number of tokens in the response. Defaults to None.
        top_p (float, optional): The cumulative probability for nucleus sampling. Defaults to 1.
        frequency_penalty (float, optional): The penalty for repeated tokens. Defaults to 0.
        presence_penalty (float, optional): The penalty for new tokens. Defaults to 0.
        max_tries (int, optional): The maximum number of attempts to get a response. Defaults to 3.
        debug (bool, optional): If True, prints debug information. Defaults to False.
        max_workers (int, optional): The maximum number of worker threads to use. Defaults to 10.
    Returns:
        list: A list of results corresponding to the input messages. If a message fails to process, its result will be None.
    Raises:
        Exception: If an error occurs during message processing, it will be printed and the result for that message will be None.
    """
            
    results = [None] * len(messages_list)  # Pre-allocate a list for results
    call_count = 0  # Counter to track the number of calls made
    max_calls = len([x for x in messages_list if x is not None])

    if debug: 
        print(f"Sending a total of {max_calls}")

    # Define a helper function to process a single message and its index
    def process_message(index, message):
        nonlocal call_count

        if message is None:
            return index, None  # Return None directly if the message is None
        
        output = run_gpt(
            client=client,
            messages=message,
            model_name=model_name,
            tools=tools,
            max_tries=max_tries,
            response_type=response_type,
            seed=seed,
            temperature=temperature,
            max_tokens=max_tokens,
            top_p=top_p,
            frequency_penalty=frequency_penalty,
            presence_penalty=presence_penalty,
            reasoning_effort=reasoning_effort,
            debug=debug
        )
        call_count += 1  # Increment the call count
        if debug: print(f"Call {call_count}/{max_calls} completed")  # Print the call count
        return index, output
    
    # Use ThreadPoolExecutor to parallelize the execution
    with concurrent.futures.ThreadPoolExecutor(max_workers=max_workers) as executor:
        futures = {executor.submit(process_message, idx, message): idx for idx, message in enumerate(messages_list)}
        
        for future in tqdm(concurrent.futures.as_completed(futures), total=len(messages_list)):
            try:
                idx, result = future.result()
                # If the result is None (no response), store a diagnostic error object
                if result is None:
                    results[idx] = {"error": "no_response"}
                else:
                    results[idx] = result  # Store the result at the correct index
            except Exception as e:
                print(f"Message processing failed with error: {str(e)}")
                # Record the exception text for debugging
                try:
                    results[futures[future]] = {"error": str(e)}
                except Exception:
                    pass

    return results



def fix_json(string, client, model_name, max_tries=3, seed=10000, debug=False):
    messages = [
        {"role": "system", "content": "You are a system that is meant to correct malformed JSON strings. The user will provide a string of a JSON, and you need to respond with the correct JSON."},
        {"role": "user", "content": string}
    ]

    tries = 0
    valid_json = None

    while tries < max_tries and valid_json is None:
        tries += 1

        if debug:
            print(f"Attempt {tries} of {max_tries} to fix JSON")

        response = run_gpt(
            client=client,
            messages=messages,
            model_name=model_name,
            max_tries=1,  # We only want one attempt per GPT call
            response_type='json',  # We'll handle JSON parsing ourselves
            seed=seed,
            debug=debug
        )

        try:
            # Try to parse the response as JSON
            valid_json = parse_json_string_plain(response)
            if debug:
                print("Successfully validated JSON output")
        except json.JSONDecodeError as json_err:
            error_message = str(json_err)
            if debug:
                print(f"JSON validation failed: {error_message}")
            # Append the error message to the messages for the next attempt
            messages.append({"role": "user", "content": f"Error encountered: {error_message}. Please try to correct the JSON again."})

    return valid_json


def parse_json_from_markdown_gpt(output):
    json_start_idx = output.find("{")
    json_end_idx = output.rfind("}")
    return output[json_start_idx : json_end_idx + 1]


def parse_json_string_plain(string):
    try:
        return json.loads(string)
    except:
        try:
            return json.loads(parse_json_from_markdown_gpt(string))
        except:
            raise ValueError("Invalid JSON string")


def parse_json_string(string, client=None, model_name=None):
    # This can be expanded to use json5 as well.
    try:
        return parse_json_string_plain(string)
    except:
        if client and model_name:
            print("Sending to GPT to fix JSON")
            fixed_json = fix_json(string, client, model_name)
            if fixed_json:
                return fixed_json
            else:
                raise ValueError("Failed to fix JSON")
