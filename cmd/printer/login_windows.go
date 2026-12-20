package main

import (
	errors "errors"
	exec "os/exec"

	registry "golang.org/x/sys/windows/registry"
)

const (
	runKey  = `Software\Microsoft\Windows\CurrentVersion\Run`
	runName = "MastersClosetPrinter"
)

func startAtLogin( folder string ) ( err error ) {
	key , _ , err := registry.CreateKey( registry.CURRENT_USER , runKey , registry.SET_VALUE )
	if err != nil { return }
	defer key.Close()
	if err = key.SetStringValue( runName , `"` + program( folder ) + `" serve` ); err != nil { return }
	started := exec.Command( program( folder ) , "serve" )
	started.Dir = folder
	if err = started.Start(); err != nil { return }
	err = started.Process.Release()
	return
}

func notAtLogin() ( err error ) {
	key , err := registry.OpenKey( registry.CURRENT_USER , runKey , registry.SET_VALUE )
	if err != nil { return }
	defer key.Close()
	if err = key.DeleteValue( runName ); errors.Is( err , registry.ErrNotExist ) { err = nil }
	return
}
