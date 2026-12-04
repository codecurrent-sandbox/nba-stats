# Multi-stage build for React frontend
FROM mcr.microsoft.com/azurelinux/base/nodejs:20 AS builder

# Accept build argument for API URL (optional)
ARG VITE_API_URL
ENV VITE_API_URL=$VITE_API_URL

WORKDIR /build
COPY package*.json ./
RUN npm ci

# Copy source and build
COPY . .
# Ensure Vite picks up the runtime API endpoint during the production build when supplied
RUN if [ -n "$VITE_API_URL" ]; then echo "VITE_API_URL=$VITE_API_URL" > .env.production; fi
RUN npm run build

# Production stage with nginx
# Pinned to a build that fixes CVE-2026-123633 (NGINX HTTP/2); never go below 1.30.6-2-azl3.0.20261120
FROM mcr.microsoft.com/azurelinux/base/nginx:1.30.8-1-azl3.0.20261128

WORKDIR /usr/share/nginx/html

# Copy built app from builder
COPY --from=builder /build/dist .

# Copy nginx configuration
COPY nginx.conf /etc/nginx/conf.d/default.conf

# Azure Linux's nginx.conf only includes nginx.conf.default (port 80), so load conf.d instead.
# The grep fails the build if the base image layout changes and the include can't be swapped.
RUN sed -i 's|include /etc/nginx/nginx.conf.default;|include /etc/nginx/conf.d/*.conf;|' /etc/nginx/nginx.conf && \
    grep -q 'include /etc/nginx/conf.d/\*.conf;' /etc/nginx/nginx.conf && \
    nginx -t

# Ensure nginx can serve the built assets
RUN chown -R nginx:nginx /usr/share/nginx/html && \
    chmod -R 755 /usr/share/nginx/html

# Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
    CMD curl -sf http://localhost/health || exit 1

EXPOSE 3001

CMD ["nginx", "-g", "daemon off;"]
