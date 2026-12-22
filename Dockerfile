FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
    && mkdir data && chown node:node data
COPY src ./src
COPY public ./public
ENV OPEN_HOMEY_HOST=0.0.0.0
USER node
EXPOSE 4859
CMD ["node", "src/server.js"]
