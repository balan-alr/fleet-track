FROM node:24-slim
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY server.js fleet.js index.html app.js style.css ./
ENV HOST=0.0.0.0
USER node
EXPOSE 3000
CMD ["npm", "start"]

