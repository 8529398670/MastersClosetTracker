// Package closetdb carries requests to E2EEDB, which stores the closet's
// records as ciphertext. It knows the address and the key to send, and
// nothing about what the records say.
//
// The address comes from config.yaml alone and the paths from the code that
// calls Do, so nobody signed in here can choose where a request goes. An
// error names what went wrong, never the key or a body.
package closetdb

import (
	bytes "bytes"
	context "context"
	errors "errors"
	io "io"
	http "net/http"
	time "time"
)

const (
	// wait is how long one request may take. It is shorter than the server's
	// own write deadline, so the page always gets an answer.
	wait = 20 * time.Second
	// maxReply is the most of an answer that is read. E2EEDB ends a page of
	// records at 8 MiB of ciphertext, which is about 11 MiB of JSON.
	maxReply = 16 * 1024 * 1024
)

var (
	// ErrNotSetUp: closet.e2eedb_url is empty, or there is no key.
	ErrNotSetUp = errors.New( "closetdb: not set up" )
	// ErrUnreachable: no answer, or not E2EEDB's.
	ErrUnreachable = errors.New( "closetdb: E2EEDB did not answer" )
	// ErrKeyRefused: E2EEDB does not take the key: it expired or was revoked.
	ErrKeyRefused = errors.New( "closetdb: E2EEDB refused the access key" )
)

// Reply is E2EEDB's answer as it came.
type Reply struct {
	Status     int
	Body       []byte
	RetryAfter string
}

// A redirect would carry the key somewhere else, so none is followed. No
// proxy from the environment either: nothing here reads the environment.
var client = &http.Client{
	Transport: &http.Transport{
		MaxIdleConnsPerHost: 8,
		IdleConnTimeout:     60 * time.Second,
		TLSHandshakeTimeout: 10 * time.Second,
	},
	CheckRedirect: func( *http.Request , []*http.Request ) ( err error ) {
		err = http.ErrUseLastResponse
		return
	},
}

// Do sends one request to base + path with key. body is nil for a GET. A
// refusal E2EEDB makes of the request itself (a conflict, a document too big)
// comes back as a Reply; one of the key is ErrKeyRefused, so it is never
// taken for the person's own sign-in having ended.
func Do( base string , key string , method string , path string , body []byte ) ( reply *Reply , err error ) {
	if base == "" || key == "" {
		err = ErrNotSetUp
		return
	}
	ctx , cancel := context.WithTimeout( context.Background() , wait )
	defer cancel()
	request , request_err := http.NewRequestWithContext( ctx , method , base + path , bytes.NewReader( body ) )
	if request_err != nil {
		err = ErrUnreachable
		return
	}
	request.Header.Set( "Authorization" , "Bearer " + key )
	request.Header.Set( "Accept" , "application/json" )
	if body != nil { request.Header.Set( "Content-Type" , "application/json" ) }
	response , send_err := client.Do( request )
	if send_err != nil {
		err = ErrUnreachable
		return
	}
	defer response.Body.Close()
	read , read_err := io.ReadAll( io.LimitReader( response.Body , maxReply + 1 ) )
	switch {
	case read_err != nil || len( read ) > maxReply:
		err = ErrUnreachable
	case response.StatusCode == http.StatusUnauthorized || response.StatusCode == http.StatusForbidden:
		err = ErrKeyRefused
	case response.StatusCode >= 300 && response.StatusCode < 400:
		err = ErrUnreachable
	case response.StatusCode >= 500:
		err = ErrUnreachable
	}
	if err != nil { return }
	reply = &Reply{ Status: response.StatusCode , Body: read , RetryAfter: response.Header.Get( "Retry-After" ) }
	return
}
