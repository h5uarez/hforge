FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --omit=dev && npm cache clean --force
COPY server.js ./
COPY db.js ./
COPY drive-auth.js ./
COPY nutrition-store.js ./
COPY migrations/ ./migrations/
COPY state-validation.js ./
COPY inactivity-reminders.js ./
COPY push-catalog.js ./
ENV NODE_ENV=production
EXPOSE 3000
CMD ["node", "server.js"]
