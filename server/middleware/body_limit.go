package middleware

import (
	io "io"

	fiber "github.com/gofiber/fiber/v3"
)

// BodyLimit holds every request body to limit bytes (server.body_limit_bytes,
// spec HTTP-6). The server streams request bodies
// (fiber.Config.StreamRequestBody), so a body over the limit would reach the
// handler unread instead of being refused before any route is known: the
// limit is held here. A body that says its size
// is refused on that alone, before a byte is read; a chunked one is read up
// to the limit and no further. Either way the refusal is the error handler's
// usual 413, with its reference and headers.
func BodyLimit( limit int ) ( handler fiber.Handler ) {
	handler = func( c fiber.Ctx ) ( err error ) {
		request := c.Request()
		length := request.Header.ContentLength()
		if length > limit {
			err = fiber.ErrRequestEntityTooLarge
			return
		}
		if stream := request.BodyStream(); stream != nil && length < 0 {
			body , read_err := io.ReadAll( io.LimitReader( stream , int64( limit ) + 1 ) )
			if read_err != nil {
				err = fiber.ErrBadRequest
				return
			}
			if len( body ) > limit {
				err = fiber.ErrRequestEntityTooLarge
				return
			}
			request.SetBody( body )
		}
		err = c.Next()
		return
	}
	return
}
