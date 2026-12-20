//go:build !windows && !darwin

package main

import errors "errors"

var errSystem = errors.New( "only Windows and macOS start it at login: run \"printer serve\" yourself" )

func startAtLogin( string ) ( err error ) {
	err = errSystem
	return
}

func notAtLogin() ( err error ) {
	err = errSystem
	return
}
