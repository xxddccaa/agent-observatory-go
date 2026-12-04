package identity

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"path"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
)

const (
	Personal = "personal"
	AllUsers = "all-users"
)

type Account struct {
	UID      *int64
	Username string
	Home     string
}

type passwdResolver struct {
	getent     func(context.Context, *int64) ([]byte, error)
	readPasswd func() ([]byte, error)
}

func (resolver passwdResolver) resolve(ctx context.Context, uid *int64) ([]Account, []string, error) {
	data, lookupErr := resolver.getent(ctx, uid)
	var accounts []Account
	if lookupErr == nil {
		accounts, lookupErr = parsePasswd(data)
		if lookupErr == nil && uid != nil {
			accounts = accountsForUID(accounts, *uid)
		}
		if lookupErr == nil && len(accounts) == 0 {
			lookupErr = fmt.Errorf("getent returned no valid account records")
		}
	}
	var warnings []string
	if lookupErr != nil {
		warnings = append(warnings, fmt.Sprintf("getent passwd unavailable (%v); falling back to /etc/passwd: LDAP/SSSD and other NSS accounts may be missing", lookupErr))
		data, err := resolver.readPasswd()
		if err != nil {
			return nil, warnings, fmt.Errorf("read /etc/passwd: %w", err)
		}
		accounts, err = parsePasswd(data)
		if err != nil {
			return nil, warnings, err
		}
		if uid != nil {
			accounts = accountsForUID(accounts, *uid)
		}
	}
	if len(accounts) == 0 {
		return nil, warnings, fmt.Errorf("no account with a valid absolute home found for requested UID")
	}
	return accounts, warnings, nil
}

func parsePasswd(data []byte) ([]Account, error) {
	accounts := []Account{}
	scanner := bufio.NewScanner(bytes.NewReader(data))
	scanner.Buffer(make([]byte, 4096), 1024*1024)
	for scanner.Scan() {
		fields := strings.Split(scanner.Text(), ":")
		if len(fields) != 7 || fields[0] == "" || strings.ContainsAny(fields[0], "\x00\r\n") {
			continue
		}
		uid, err := strconv.ParseUint(fields[2], 10, 32)
		if err != nil || !path.IsAbs(fields[5]) || strings.ContainsAny(fields[5], "\x00\r\n") {
			continue
		}
		uidValue := int64(uid)
		accounts = append(accounts, Account{UID: &uidValue, Username: fields[0], Home: path.Clean(fields[5])})
	}
	if err := scanner.Err(); err != nil {
		return nil, fmt.Errorf("parse passwd records: %w", err)
	}
	sort.SliceStable(accounts, func(first, second int) bool { return *accounts[first].UID < *accounts[second].UID })
	return accounts, nil
}

func accountsForUID(accounts []Account, uid int64) []Account {
	for _, account := range accounts {
		if account.UID != nil && *account.UID == uid {
			return []Account{account}
		}
	}
	return nil
}

func UniqueHomes(accounts []Account) []Account {
	ordered := append([]Account(nil), accounts...)
	sort.SliceStable(ordered, func(first, second int) bool { return *ordered[first].UID < *ordered[second].UID })
	seen := make(map[string]bool)
	unique := []Account{}
	for _, account := range ordered {
		home := filepath.Clean(account.Home)
		if resolved, err := filepath.EvalSymlinks(home); err == nil {
			home = resolved
		}
		if !seen[home] {
			seen[home] = true
			account.Home = home
			unique = append(unique, account)
		}
	}
	return unique
}

func FindUID(accounts []Account, uid int64) (Account, bool) {
	for _, account := range accounts {
		if account.UID != nil && *account.UID == uid {
			return account, true
		}
	}
	return Account{}, false
}

func HomeOwner(path string, accounts []Account) (Account, bool) {
	path = homePrefixPath(path)
	var owner Account
	matches := 0
	for _, account := range accounts {
		relative, err := filepath.Rel(homePrefixPath(account.Home), path)
		if err == nil && relative != ".." && !strings.HasPrefix(relative, ".."+string(filepath.Separator)) && !filepath.IsAbs(relative) {
			owner = account
			matches++
		}
	}
	return owner, matches == 1
}

func homePrefixPath(path string) string {
	path = filepath.Clean(path)
	for ancestor := path; ; ancestor = filepath.Dir(ancestor) {
		if resolved, err := filepath.EvalSymlinks(ancestor); err == nil {
			relative, err := filepath.Rel(ancestor, path)
			if err == nil {
				return filepath.Join(resolved, relative)
			}
		}
		if filepath.Dir(ancestor) == ancestor {
			return path
		}
	}
}
