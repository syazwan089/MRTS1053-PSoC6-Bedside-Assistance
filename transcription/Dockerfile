FROM python:3.12-slim-bookworm
WORKDIR /worker
RUN pip install --no-cache-dir faster-whisper==1.2.1
RUN python -c 'import urllib.request as u, pathlib; pathlib.Path("model").mkdir(); [u.urlretrieve("https://huggingface.co/mobiuslabsgmbh/faster-whisper-large-v3-turbo/resolve/0a363e9161cbc7ed1431c9597a8ceaf0c4f78fcf/"+f,"model/"+f) for f in ("config.json","tokenizer.json","preprocessor_config.json","vocabulary.json","model.bin")]'
ENV HF_HUB_OFFLINE=1
COPY worker.py .
USER nobody
CMD ["python","-u","worker.py"]
