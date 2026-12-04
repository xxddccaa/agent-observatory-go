package indexer

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/agent-observatory/agent-observatory-go/internal/adapters"
	"github.com/agent-observatory/agent-observatory-go/internal/discovery"
	"github.com/agent-observatory/agent-observatory-go/internal/identity"
	"github.com/agent-observatory/agent-observatory-go/internal/model"
)

type ownedAdapter struct {
	discovered bool
	adapters.Adapter
	owner identity.Account
	root  string
}

func (adapter *ownedAdapter) Discover(full bool) ([]adapters.SourceDescriptor, error) {
	adapter.discovered = false
	if adapter.root != "" {
		info, err := os.Stat(adapter.root)
		if errors.Is(err, os.ErrNotExist) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		if !info.IsDir() {
			return nil, fmt.Errorf("source root is not a directory: %s", adapter.root)
		}
		directory, err := os.Open(adapter.root)
		if err != nil {
			return nil, err
		}
		_, readErr := directory.ReadDir(1)
		closeErr := directory.Close()
		if readErr != nil && !errors.Is(readErr, io.EOF) {
			return nil, readErr
		}
		if closeErr != nil {
			return nil, closeErr
		}
	}
	adapter.discovered = true
	sources, err := adapter.Adapter.Discover(full)
	username := adapter.owner.Username
	for sourceIndex := range sources {
		sources[sourceIndex].SourceUID = adapter.owner.UID
		if username != "" {
			sources[sourceIndex].SourceUser = &username
		}
		sources[sourceIndex].SourceHome = adapter.owner.Home
	}
	return sources, err
}

func (adapter *ownedAdapter) discoveryErrors() []discovery.PathError {
	if !adapter.discovered {
		return nil
	}
	if reporter, ok := adapter.Adapter.(interface{ DiscoveryErrors() []discovery.PathError }); ok {
		return reporter.DiscoveryErrors()
	}
	return nil
}

func expandForHome(raw, home string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "~" {
		trimmed = home
	}
	if strings.HasPrefix(trimmed, "~/") || strings.HasPrefix(trimmed, `~\`) {
		trimmed = filepath.Join(home, trimmed[2:])
	}
	if trimmed == "" {
		return "", fmt.Errorf("empty source root")
	}
	return filepath.Abs(trimmed)
}

func (idx *Indexer) refreshAccounts(ctx context.Context) []model.RootError {
	if idx.startupError != nil {
		return []model.RootError{rootError(idx.currentAccount, "", "identity", idx.startupError)}
	}
	accounts := []identity.Account{idx.currentAccount}
	if idx.collectionMode == identity.AllUsers {
		var warnings []string
		var err error
		accounts, warnings, err = idx.accountDiscovery(ctx)
		warning := strings.Join(warnings, "; ")
		if warning != "" && warning != idx.lastWarning && idx.onWarning != nil {
			idx.onWarning(warning)
		}
		idx.lastWarning = warning
		if err != nil {
			idx.accounts = []identity.Account{}
			idx.adapters = nil
			return []model.RootError{rootError(idx.currentAccount, "/etc/passwd", "accounts", err)}
		}
	}
	idx.accounts = accounts
	homes := accounts
	if idx.collectionMode == identity.AllUsers {
		homes = identity.UniqueHomes(accounts)
	}
	base := idx.layouts
	if base == nil {
		base = discovery.KnownLayouts
	}
	agents := make([]string, 0, len(base))
	for agent := range base {
		agents = append(agents, agent)
	}
	sort.Strings(agents)
	type accountRoot struct {
		owner identity.Account
		agent string
		path  string
	}
	var homeRoots, extraRoots []accountRoot
	var rootErrors []model.RootError
	for _, account := range homes {
		info, err := os.Stat(account.Home)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			rootErrors = append(rootErrors, rootError(account, account.Home, "home", err))
			continue
		}
		if !info.IsDir() {
			continue
		}
		for _, agent := range agents {
			for _, raw := range base[agent] {
				root, err := expandForHome(raw, account.Home)
				if err != nil {
					rootErrors = append(rootErrors, rootError(account, raw, "root", err))
					continue
				}
				if _, err := os.Stat(root); errors.Is(err, os.ErrNotExist) {
					continue
				}
				homeRoots = append(homeRoots, accountRoot{account, agent, root})
			}
		}
	}
	extraAgents := make([]string, 0, len(idx.extraRoots))
	for agent := range idx.extraRoots {
		extraAgents = append(extraAgents, agent)
	}
	sort.Strings(extraAgents)
	for _, agent := range extraAgents {
		for _, raw := range idx.extraRoots[agent] {
			root, err := expandForHome(raw, idx.currentAccount.Home)
			if err != nil {
				rootErrors = append(rootErrors, rootError(idx.currentAccount, raw, "owner", err))
				continue
			}
			owner := idx.currentAccount
			if idx.collectionMode == identity.AllUsers {
				uid, err := identity.OwnerUID(root)
				if errors.Is(err, os.ErrNotExist) {
					continue
				}
				if err != nil || uid == nil {
					if err == nil {
						err = fmt.Errorf("cannot confirm directory owner")
					}
					rootErrors = append(rootErrors, rootError(identity.Account{}, root, "owner", err))
					continue
				}
				var found bool
				owner, found = identity.FindUID(accounts, *uid)
				if !found {
					rootErrors = append(rootErrors, rootError(identity.Account{UID: uid}, root, "owner", fmt.Errorf("directory owner UID %d is not in discovered accounts; skipping", *uid)))
					continue
				}
			}
			extraRoots = append(extraRoots, accountRoot{owner, agent, root})
		}
	}
	var roots []accountRoot
	if idx.collectionMode == identity.AllUsers {
		roots = append(extraRoots, homeRoots...)
	} else {
		roots = append(homeRoots, extraRoots...)
	}
	var registered []adapters.Adapter
	seen := make(map[string]bool)
	activeCache := make(map[string]adapters.Adapter)
	for _, root := range roots {
		canonical := root.agent + "\x00" + discovery.CachedResolve(root.path)
		if seen[canonical] {
			continue
		}
		seen[canonical] = true
		key := fmt.Sprintf("%v\x00%s\x00%s", uidValue(root.owner.UID), root.agent, root.path)
		adapter := idx.adapterCache[key]
		if adapter == nil {
			adapter = adapterForRoot(root.agent, root.path)
		}
		activeCache[key] = adapter
		registered = append(registered, &ownedAdapter{Adapter: adapter, owner: root.owner, root: root.path})
	}
	idx.adapters = registered
	idx.adapterCache = activeCache
	return rootErrors
}

func (idx *Indexer) backfillOwners(ctx context.Context, pairs []discoveredSource) error {
	accounts := idx.accounts
	if accounts == nil {
		accounts = []identity.Account{idx.currentAccount}
	}
	owners := make(map[string]identity.Account)
	for _, pair := range pairs {
		if pair.desc.SourceUser != nil {
			owners[pair.desc.Identity] = identity.Account{UID: pair.desc.SourceUID, Username: *pair.desc.SourceUser}
		}
	}
	sources, err := idx.store.ListUnownedSources(ctx, idx.currentAccount.UID != nil)
	if err != nil {
		return err
	}
	if len(sources) == 0 {
		return nil
	}
	homes := identity.UniqueHomes(accounts)
	return idx.store.WithWriterTx(ctx, func(tx *sql.Tx) error {
		for _, source := range sources {
			var owner identity.Account
			var found bool
			if source.UID != nil {
				owner, found = identity.FindUID(accounts, *source.UID)
				if !found {
					continue
				}
			} else {
				owner, found = owners[source.Identity]
			}
			if !found && source.Path != "" {
				if uid, err := identity.OwnerUID(source.Path); err == nil && uid != nil {
					owner, found = identity.FindUID(accounts, *uid)
				} else {
					owner, found = identity.HomeOwner(source.Path, homes)
				}
			}
			if source.User != nil && *source.User != owner.Username {
				continue
			}
			if found && owner.Username != "" {
				if err := idx.store.SetSourceOwnerTx(ctx, tx, source, owner.UID, owner.Username); err != nil {
					return err
				}
			}
		}
		return nil
	})
}

func rootError(owner identity.Account, path, stage string, err error) model.RootError {
	return model.RootError{UID: owner.UID, Username: owner.Username, Path: path, Stage: stage, Message: err.Error()}
}

func sourceError(source adapters.SourceDescriptor, stage string, err error) model.RootError {
	owner := identity.Account{UID: source.SourceUID}
	if source.SourceUser != nil {
		owner.Username = *source.SourceUser
	}
	return rootError(owner, source.Path, stage, err)
}

func uidValue(uid *int64) any {
	if uid == nil {
		return nil
	}
	return *uid
}
