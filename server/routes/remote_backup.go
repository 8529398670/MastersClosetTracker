package routes

import (
	context "context"
	errors "errors"
	net "net/url"
	strings "strings"
	time "time"

	fiber "github.com/gofiber/fiber/v3"

	client "github.com/8529398670/E2EEDB/client"

	apidoc "github.com/8529398670/MastersClosetTracker/server/apidoc"
	backup "github.com/8529398670/MastersClosetTracker/server/backup"
	jobs "github.com/8529398670/MastersClosetTracker/server/jobs"
	logs "github.com/8529398670/MastersClosetTracker/server/logs"
	models "github.com/8529398670/MastersClosetTracker/server/models"
)

// The second copy of the backups, in an E2EEDB folder (server/backup/remote.go):
// the panel on the owner's Jobs screen. The address is backups.remote_url in
// config.yaml. The access key is sealed in control.db and never shown again.

// remoteCheckTimeout is how long the owner waits for a new key to be tried.
const remoteCheckTimeout = 25 * time.Second

type remoteBackupReply struct {
	URL       string     `json:"url" jsonschema_description:"backups.remote_url; empty when it is off."`
	Ready     bool       `json:"ready" jsonschema_description:"Whether copies are made: there is an address and an access key for it."`
	HasKey    bool       `json:"has_key"`
	Folder    string     `json:"folder" jsonschema_description:"The E2EEDB folder the key is for."`
	ExpiresAt *time.Time `json:"expires_at" jsonschema_description:"When the access key stops working, or null."`
	LastAt    *time.Time `json:"last_at" jsonschema_description:"When the newest copy there was made, or null."`
	LastBytes int64      `json:"last_bytes"`
	Kept      int        `json:"kept" jsonschema_description:"How many copies are there."`
}

func ( remoteBackupReply ) APIName() ( name string ) { name = "RemoteBackup"; return }

// @route("GET /api/owner/remote-backup", summary="The second copy of the backups",
//     tag="Owner", role=OWNER, feature="jobs",
// )
func ( handlers *Handlers ) getRemoteBackup( c fiber.Ctx , in *apidoc.None ) ( reply *remoteBackupReply , err error ) {
	record , err := models.GetRemoteBackup( handlers.Instances.Control() )
	if err != nil { return }
	reply = &remoteBackupReply{ URL: handlers.cfg().Backups.RemoteURL }
	if record == nil { return }
	reply.HasKey , reply.Ready = true , reply.URL != "" && reply.URL == record.URL
	reply.Folder , reply.ExpiresAt , reply.LastAt , reply.LastBytes , reply.Kept = record.Folder , record.ExpiresAt , record.LastAt , record.LastBytes , record.Kept
	return
}

// remoteRefusal says why an access key was not taken, as something the owner
// can act on.
func remoteRefusal( cause error ) ( err error ) {
	var answered *client.APIError
	var unreachable *net.Error
	switch {
	case errors.Is( cause , backup.ErrRemoteToken ):
		err = refuse( fiber.StatusBadRequest , backup.ErrRemoteToken.Error() )
	case errors.Is( cause , backup.ErrRemoteReadOnly ) , errors.Is( cause , backup.ErrRemoteInUse ):
		err = refuse( fiber.StatusConflict , cause.Error() )
	case errors.As( cause , &answered ) && ( answered.Status == fiber.StatusUnauthorized || answered.Status == fiber.StatusForbidden ):
		err = refuse( fiber.StatusConflict , "remote_key_refused" )
	case errors.As( cause , &answered ) || errors.As( cause , &unreachable ) || errors.Is( cause , context.DeadlineExceeded ):
		err = refuse( fiber.StatusConflict , "remote_unreachable" )
	default:
		err = refuse( fiber.StatusConflict , "remote_check_failed" , fiber.Map{ "detail": cause.Error() } )
	}
	return
}

type saveRemoteBackupRequest struct {
	URL   string `json:"url" jsonschema:"minLength=1,maxLength=300" error:"remote_url_invalid"`
	Token string `json:"token" jsonschema:"minLength=1,maxLength=4000" error:"remote_token_invalid"`
}

// saveRemoteBackup tries the key before it replaces another.
//
// @route("POST /api/owner/remote-backup", summary="Set where the second copy goes",
//     tag="Owner", role=OWNER, feature="jobs", errors=(409,),
//     description="token is a read and write access key for one E2EEDB folder used for nothing else. It is tried "
//         "first, and sets backups.remote_url. It is in no answer afterwards: keep a copy, since it is what opens "
//         "the backups if this server is lost.",
// )
func ( handlers *Handlers ) saveRemoteBackup( c fiber.Ctx , in *saveRemoteBackupRequest ) ( reply *remoteBackupReply , err error ) {
	address := strings.TrimRight( strings.TrimSpace( in.URL ) , "/" )
	if parsed , parse_err := net.Parse( address ); parse_err != nil || ( parsed.Scheme != "http" && parsed.Scheme != "https" ) || parsed.Host == "" || parsed.Path != "" {
		err = refuse( fiber.StatusBadRequest , "remote_url_invalid" )
		return
	}
	remote , err := backup.OpenRemote( address , in.Token )
	if err != nil {
		err = remoteRefusal( err )
		return
	}
	ctx , cancel := context.WithTimeout( c.Context() , remoteCheckTimeout )
	defer cancel()
	record , err := remote.Check( ctx )
	if err != nil {
		err = remoteRefusal( err )
		return
	}
	if address != handlers.cfg().Backups.RemoteURL {
		snapshot , settings_err := handlers.Settings.Snapshot()
		if settings_err != nil { return nil , settings_err }
		if _ , settings_err = handlers.Settings.Save( snapshot.Version , map[string]any{ "backups.remote_url": address } ); settings_err != nil { return nil , settingsRefusal( settings_err ) }
	}
	record.URL = address
	// The first copy is made at the next run, whatever is there already.
	record.Asked = true
	if err = models.SaveRemoteBackup( handlers.Instances.Control() , record , strings.TrimSpace( in.Token ) ); err != nil { return }
	handlers.audit( c , logs.KindAdmin , "remote backup set" , fiber.Map{ "url": address , "folder": record.Folder } )
	reply , err = handlers.getRemoteBackup( c , nil )
	return
}

// @route("POST /api/owner/remote-backup/delete", summary="Stop making the second copy",
//     tag="Owner", role=OWNER, feature="jobs",
//     description="Forgets the access key. The copies already there stay.",
// )
func ( handlers *Handlers ) deleteRemoteBackup( c fiber.Ctx , in *apidoc.None ) ( reply *okReply , err error ) {
	if err = models.DeleteRemoteBackup( handlers.Instances.Control() ); err != nil { return }
	handlers.audit( c , logs.KindAdmin , "remote backup removed" , nil )
	reply = &okReply{ Ok: true }
	return
}

// @route("POST /api/owner/remote-backup/run", summary="Back up now",
//     tag="Owner", role=OWNER, feature="jobs", status=202, errors=(409,),
//     description="Starts the remote-backup job whether or not a copy is due. GET /api/owner/jobs says how it went.",
// )
func ( handlers *Handlers ) runRemoteBackup( c fiber.Ctx , in *apidoc.None ) ( reply *okReply , err error ) {
	found , err := models.AskForRemoteBackup( handlers.Instances.Control() )
	if err != nil { return }
	if found == false {
		err = refuse( fiber.StatusConflict , "remote_no_key" )
		return
	}
	reply , err = handlers.runJob( c , &jobNamePath{ Name: jobs.RemoteBackupJob } )
	return
}
