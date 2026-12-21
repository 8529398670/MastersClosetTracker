# syntax=docker/dockerfile:1

# The public website (site/), built and started by docker/run_site.sh. It is an
# image of its own with nothing of the closet app's server in it.

FROM golang:1.26-alpine AS builder
LABEL app.masters-closet.build=true
WORKDIR /build
COPY go.mod go.sum ./
RUN go mod download
COPY site/*.go ./site/
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/site ./site

FROM alpine:3.24
LABEL app.masters-closet.build=true
RUN addgroup -S -g 10001 app && adduser -S -u 10001 -G app -h /app -s /sbin/nologin app
WORKDIR /app
RUN mkdir closet && chown app:app closet && chmod 700 closet
COPY --from=builder /out/site ./bin/site
# The same list as shared in site/files.go: a file missing here stops it from
# starting.
COPY static/vendor/bootstrap.min.css static/vendor/bootstrap-icons.min.css static/vendor/qrcode.js static/vendor/qr-code-styling.min.js ./static/vendor/
COPY static/vendor/fonts/bootstrap-icons.woff2 ./static/vendor/fonts/
COPY static/css/style.css ./static/css/
COPY static/icon.png ./static/
COPY static/img/logo.png static/img/verified.png ./static/img/
COPY static/js/dom.js static/js/i18n.js ./static/js/
COPY static/js/closet/pieces.js static/js/closet/languages.js static/js/closet/phone_code.js static/js/closet/pass.js static/js/closet/print_page.js static/js/closet/family_form.js ./static/js/closet/
COPY site/www ./site/www
COPY config/language.yaml ./config/
USER app
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 CMD ["/app/bin/site", "-listen", "127.0.0.1:8070", "health"]
ENTRYPOINT ["/app/bin/site"]
CMD ["-listen", "0.0.0.0:8070"]
