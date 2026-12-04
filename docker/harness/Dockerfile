# Throwaway harness image: one turn of one CLI per container (see apps/server/src/modules/chat/harness.ts).
# Build:  docker build -t zetta-harness:latest docker/harness
# Claude Code, Codex and Pi are installed, so a person's own subscription of any of them can run here; add other CLIs with their
# official install steps if you want them in containers.
FROM node:22-slim
# git (and CA certificates for https clones) so code-enabled bots can clone, commit and push from inside the container.
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates openssh-client && rm -rf /var/lib/apt/lists/*
ARG CLAUDE_CODE_VERSION=2.1.312
ARG CODEX_VERSION=0.163.0
ARG PI_VERSION=1.8.0
# Pi's own instructions: no install scripts. It is apart from the others because Claude Code needs its one.
RUN npm install -g @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION} @openai/codex@${CODEX_VERSION} \
 && npm install -g --ignore-scripts @earendil-works/pi-coding-agent@${PI_VERSION} && npm cache clean --force \
 && useradd --uid 10001 --create-home --home-dir /home/agent agent || true
USER 10001:10001
WORKDIR /work
ENV HOME=/home/agent
# The node base image would run unknown commands as scripts; run exactly the command we pass.
ENTRYPOINT []
