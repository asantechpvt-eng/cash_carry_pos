# AsanTech POS realtime server — plain Node + Socket.IO, no build step.
FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY server.js ./
EXPOSE 4000
CMD ["node", "server.js"]
