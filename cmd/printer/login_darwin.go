package main

import (
	bytes "bytes"
	context "context"
	xml "encoding/xml"
	fmt "fmt"
	os "os"
	exec "os/exec"
	filepath "path/filepath"
	strings "strings"
)

const agent = "org.masterscloset.printer"

// Started again if it crashes, not if it was told to stop.
const agentFile = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key><string>%s</string>
	<key>ProgramArguments</key><array><string>%s</string><string>serve</string></array>
	<key>RunAtLoad</key><true/>
	<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
	<key>ProcessType</key><string>Interactive</string>
</dict>
</plist>
`

func agentPath() ( path string , err error ) {
	home , err := os.UserHomeDir()
	path = filepath.Join( home , "Library" , "LaunchAgents" , agent + ".plist" )
	return
}

func domain() ( name string ) {
	name = fmt.Sprintf( "gui/%d" , os.Getuid() )
	return
}

func startAtLogin( folder string ) ( err error ) {
	if err = notAtLogin(); err != nil { return }
	path , err := agentPath()
	if err != nil { return }
	if err = os.MkdirAll( filepath.Dir( path ) , 0o755 ); err != nil { return }
	var quoted bytes.Buffer
	if err = xml.EscapeText( &quoted , []byte( program( folder ) ) ); err != nil { return }
	if err = os.WriteFile( path , []byte( fmt.Sprintf( agentFile , agent , quoted.String() ) ) , 0o644 ); err != nil { return }
	_ , err = run( "launchctl" , "bootstrap" , domain() , path )
	return
}

func notAtLogin() ( err error ) {
	path , err := agentPath()
	if err != nil { return }
	if _ , missing := run( "launchctl" , "print" , domain() + "/" + agent ); missing == nil {
		// It may say it is still stopping, which is fine.
		if _ , err = run( "launchctl" , "bootout" , domain() + "/" + agent ); err != nil && strings.Contains( err.Error() , "in progress" ) { err = nil }
		if err != nil { return }
	}
	if err = os.Remove( path ); os.IsNotExist( err ) { err = nil }
	return
}

// run answers what the command printed, in the error when it fails.
func run( command string , arguments ...string ) ( output []byte , err error ) {
	ctx , cancel := context.WithTimeout( context.Background() , sendWait )
	defer cancel()
	running := exec.CommandContext( ctx , command , arguments... )
	output , err = running.CombinedOutput()
	output = bytes.TrimSpace( output )
	if ctx.Err() != nil { err = ctx.Err() }
	if err != nil { err = fmt.Errorf( "%w %s" , err , output ) }
	return
}
