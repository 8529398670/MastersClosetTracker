package config

import (
	os "os"
	filepath "path/filepath"
	strings "strings"
	testing "testing"
)

func TestResolveSecretInContainer( t *testing.T ) {
	useTestDefaults( t )
	dir := t.TempDir()
	path := filepath.Join( dir , "config.yaml" )
	os.WriteFile( path , defaultsYAML , 0o600 )
	inContainer( t , path , dir )
	if _ , err := resolveSecret( path , dir ); err == nil || strings.Contains( err.Error() , "docker/run.sh" ) == false {
		t.Fatalf( "expected a pointer to docker/run.sh, got %v" , err )
	}
}

func TestFreshInstallGetsAKeyButExistingDataDoesNot( t *testing.T ) {
	useTestDefaults( t )
	dir := t.TempDir()
	path := filepath.Join( dir , "config.yaml" )
	os.WriteFile( path , defaultsYAML , 0o600 )

	database := filepath.Join( dir , DatabaseFileName )
	os.WriteFile( database , []byte( "x" ) , 0o600 )
	if _ , err := resolveSecret( path , dir ); err == nil || strings.Contains( err.Error() , "Restore secret.key" ) == false {
		t.Fatalf( "expected a refusal, got %v" , err )
	}
	if isFile( SecretPathFor( path ) ) { t.Fatal( "a key was created beside existing data" ) }
	os.Remove( database )
	state , err := resolveSecret( path , dir )
	if err != nil || state.Created == false || len( state.Key ) != 64 {
		t.Fatalf( "%+v %v" , state , err )
	}
}

func TestDefaultsCarryNoSecret( t *testing.T ) {
	useTestDefaults( t )
	for _ , produce := range []func() ( []byte , error ){ NewFileContent , ExampleFileContent } {
		content , err := produce()
		if err != nil { t.Fatal( err ) }
		if strings.Contains( string( content ) , "secret_key:" ) {
			t.Fatal( "secret_key in generated config" )
		}
	}
}
