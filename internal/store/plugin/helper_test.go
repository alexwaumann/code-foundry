package plugin_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"sync/atomic"
	"time"

	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// The test binary doubles as the plugins these tests run: a package's bin/plugin is a
// script that executes a second, uninstrumented build of it (plugin.HelperBin) with
// CF_PLUGIN_HELPER set to a mode.

func init() {
	if mode := os.Getenv("CF_PLUGIN_HELPER"); mode != "" {
		os.Exit(helper(mode))
	}
}

func helper(mode string) int {
	switch mode {
	case "crash":
		fmt.Fprintln(os.Stderr, "boom: no config")
		return 3
	case "silent":
		_, _ = io.Copy(io.Discard, os.Stdin)
		return 0
	case "noping":
		return noPing()
	case "pushenv", "quietenv", "slowenv":
		if err := pluginsdk.Serve(envPlugin(mode)); err != nil {
			fmt.Fprintln(os.Stderr, "serve:", err)
			return 1
		}
		return 0
	case "owned":
		if err := pluginsdk.Serve(ownedPlugin()); err != nil {
			fmt.Fprintln(os.Stderr, "serve:", err)
			return 1
		}
		return 0
	case "ok":
		if err := pluginsdk.Serve(okPlugin()); err != nil {
			fmt.Fprintln(os.Stderr, "serve:", err)
			return 1
		}
		return 0
	}
	if fn, ok := extraHelpers[mode]; ok {
		return fn()
	}
	fmt.Fprintln(os.Stderr, "unknown helper mode", mode)
	return 2
}

func msg(s string) (pluginsdk.CommandResult, error) { return pluginsdk.CommandResult{Message: s}, nil }

// okPlugin is the well-behaved test plugin.
func okPlugin() pluginsdk.Plugin {
	invoke := func(command string, args map[string]string) pluginsdk.CommandFunc {
		return func(ctx context.Context, h *pluginsdk.Host, req pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
			res, err := h.Invoke(ctx, pluginsdk.InvokeParams{Command: command, Args: args, Context: req.Context})
			if err != nil {
				return msg(fmt.Sprintf("code %d: %v", pluginsdk.ErrorCode(err), err))
			}
			return res.CommandResult, nil
		}
	}
	release, pickedLater := make(chan struct{}, 1), make(chan string, 1)
	var changed atomic.Value // the last secret/changed, "key deleted=true"
	changed.Store("")
	return pluginsdk.Plugin{
		OnSecretChanged: func(_ context.Context, _ *pluginsdk.Host, c pluginsdk.SecretChanged) {
			changed.Store(fmt.Sprintf("%s deleted=%v", c.Key, c.Deleted))
		},
		Init: func(_ context.Context, h *pluginsdk.Host) error {
			h.Log().Info("started", "data", h.DataDir() != "")
			fmt.Println("stray stdout line") // must land in the log, not the protocol
			return nil
		},
		Commands: map[string]pluginsdk.CommandFunc{
			"greet": func(_ context.Context, _ *pluginsdk.Host, req pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
				return pluginsdk.CommandResult{Message: "hello " + req.Arg("name"), JSON: json.RawMessage(`{"greeted":"` + req.Arg("name") + `"}`)}, nil
			},
			"env": func(context.Context, *pluginsdk.Host, pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
				return msg(os.Getenv("CODE_FOUNDRY_PLUGIN") + " " + os.Getenv("CODE_FOUNDRY_TOKEN") + " " + os.Getenv("CF_SECRET_PARENT"))
			},
			"send": func(ctx context.Context, h *pluginsdk.Host, req pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
				res, err := h.Invoke(ctx, pluginsdk.InvokeParams{Command: "thread.send", Args: map[string]string{"text": req.Arg("text")}, Context: req.Context})
				return res.CommandResult, err
			},
			"archive": invoke("thread.archive", nil),
			// A question, whose refusal says the page's code too (its data).
			"ask": func(ctx context.Context, h *pluginsdk.Host, req pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
				res, err := h.Invoke(ctx, pluginsdk.InvokeParams{Command: "dialog.show", Args: map[string]string{"title": "Publish the notes?", "buttons": `[{"id":"publish","label":"Publish"}]`}, Context: req.Context})
				var perr *pluginsdk.Error
				if errors.As(err, &perr) {
					return msg(fmt.Sprintf("code %d %s: %v", perr.Code, perr.Data, err))
				}
				if err != nil {
					return msg(err.Error())
				}
				return res.CommandResult, nil
			},
			// A pick (picker.show); with leave, the command returns once release runs and leaves
			// the pick to a goroutine, whose answer later says.
			"pick": func(ctx context.Context, h *pluginsdk.Host, req pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
				pick := func(ctx context.Context) (pluginsdk.CommandResult, error) {
					res, err := h.Invoke(ctx, pluginsdk.InvokeParams{Command: "picker.show", Args: map[string]string{"title": "Branch", "items": `[{"id":"main","name":"main"}]`}, Context: req.Context})
					if err != nil {
						return msg(fmt.Sprintf("code %d: %v", pluginsdk.ErrorCode(err), err))
					}
					return res.CommandResult, nil
				}
				if req.Arg("leave") == "" {
					return pick(ctx)
				}
				go func() {
					r, _ := pick(context.Background())
					pickedLater <- r.Message
				}()
				<-release
				return msg("left")
			},
			"release": func(context.Context, *pluginsdk.Host, pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
				release <- struct{}{}
				return msg("released")
			},
			"later": func(context.Context, *pluginsdk.Host, pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
				return msg(<-pickedLater)
			},
			"manage": invoke("plugin.enable", map[string]string{"name": "x"}),
			"yes": func(ctx context.Context, h *pluginsdk.Host, req pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
				args := map[string]string{}
				if req.Arg("force") != "" {
					args["force"] = req.Arg("force")
				}
				res, err := h.Invoke(ctx, pluginsdk.InvokeParams{Command: req.Arg("command"), Args: args, Context: req.Context, Confirm: pluginsdk.ConfirmYes})
				if err != nil {
					return msg(fmt.Sprintf("code %d: %v", pluginsdk.ErrorCode(err), err))
				}
				return res.CommandResult, nil
			},
			"unopened": func(ctx context.Context, h *pluginsdk.Host, _ pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
				err := h.UpdatePage(ctx, "i", pluginsdk.Page{Key: "page", Title: "Page"})
				return msg(fmt.Sprintf("code %d: %v", pluginsdk.ErrorCode(err), err))
			},
			"remember": func(ctx context.Context, h *pluginsdk.Host, req pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
				if err := h.Secrets().Set(ctx, "word", req.Arg("word")); err != nil {
					return msg(fmt.Sprintf("code %d: %v", pluginsdk.ErrorCode(err), err))
				}
				return msg("remembered")
			},
			"recall": func(ctx context.Context, h *pluginsdk.Host, _ pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
				v, ok, err := h.Secrets().Get(ctx, "word")
				if err != nil {
					return msg(fmt.Sprintf("code %d: %v", pluginsdk.ErrorCode(err), err))
				}
				if !ok {
					return msg("nothing")
				}
				return msg(v)
			},
			// peek and forget pass any key, unchecked by the SDK, to secret/get and
			// secret/delete (secrets_test.go's namespace escapes).
			"peek": func(ctx context.Context, h *pluginsdk.Host, req pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
				v, ok, err := h.Secrets().Get(ctx, req.Arg("key"))
				switch {
				case err != nil:
					return msg(fmt.Sprintf("code %d", pluginsdk.ErrorCode(err)))
				case !ok:
					return msg("nothing")
				}
				return msg("value " + v)
			},
			"forget": func(ctx context.Context, h *pluginsdk.Host, req pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
				if err := h.Secrets().Delete(ctx, req.Arg("key")); err != nil {
					return msg(fmt.Sprintf("code %d", pluginsdk.ErrorCode(err)))
				}
				return msg("forgotten")
			},
			"slow": func(ctx context.Context, _ *pluginsdk.Host, _ pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
				<-ctx.Done()
				return msg("late")
			},
			"changed": func(context.Context, *pluginsdk.Host, pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
				return msg(changed.Load().(string))
			},
			"fail": func(context.Context, *pluginsdk.Host, pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
				return pluginsdk.CommandResult{}, errors.New("it broke")
			},
		},
	}
}

// noPing answers initialize, then never answers a ping.
func noPing() int {
	c := hostkit.NewConn(os.Stdin, os.Stdout, hostkit.ConnOptions{
		Handle: func(ctx context.Context, method string, _ json.RawMessage) (any, error) {
			if method == hostkit.MethodInitialize {
				return hostkit.InitializeResult{Protocol: pluginsdk.ProtocolVersion}, nil
			}
			select {
			case <-ctx.Done():
			case <-time.After(time.Hour):
			}
			return nil, nil
		},
	})
	<-c.Done()
	return 0
}
