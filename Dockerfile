FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production PORT=8080 HOST=0.0.0.0 PIGEONHOLE_DATA_DIR=/data
COPY . .
RUN mkdir -p /data && chown node:node /data
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://localhost:8080/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# docker-start.sh drops from root to the "node" user before starting Pigeonhole.
CMD ["sh", "docker-start.sh"]
