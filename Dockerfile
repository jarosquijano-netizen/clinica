FROM node:22-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 python3-venv libsndfile1 libgomp1 ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json ./
RUN npm install
COPY . .
RUN npm run build

RUN python3 -m venv /opt/pronunciada-venv \
    && /opt/pronunciada-venv/bin/pip install --no-cache-dir pronunciada==1.1.0

ENV PATH="/opt/pronunciada-venv/bin:${PATH}"
ENV PRONUNCIATION_ENABLED=true
ENV PRONUNCIADA_THREADS=2
ENV PORT=3000

EXPOSE 3000
CMD ["node", "server.js"]
