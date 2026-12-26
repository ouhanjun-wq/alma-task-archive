package lead

import (
	"context"
	"crypto/sha256"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/yetone/alma/server-go/internal/jsonx"
)

// BudgetHost resolves provider identity without examining environment secrets.
type BudgetHost interface {
	LeadModelPool(ctx context.Context, model string) (bool, error)
	SendLeadAlma(ctx context.Context, id, text, from, model, effort string) (int, any)
}

type leadBudgetChild struct {
	ref, agent string
	fresh      bool
}

var batchKeyPattern = regexp.MustCompile(`^[A-Za-z0-9_.:/-]{1,128}$`)

func leadBatchBinding(b *jsonx.Object, parent, project, model string, isolated bool) (string, error) {
	task, module, scope, account := trimmed(b.Val("taskKey")), trimmed(b.Val("moduleKey")), trimmed(b.Val("permissionScope")), trimmed(b.Val("accountRef"))
	if !b.Has("taskKey") && !b.Has("moduleKey") && !b.Has("permissionScope") && !b.Has("accountRef") {
		return "", nil
	}
	if isolated || project == "" || model == "" || !batchKeyPattern.MatchString(task) ||
		!batchKeyPattern.MatchString(module) || !batchKeyPattern.MatchString(scope) || !batchKeyPattern.MatchString(account) {
		return "", errf(400, "batch requires an ordinary project thread and explicit taskKey, moduleKey, permissionScope and accountRef")
	}
	return fmt.Sprintf("%x", sha256.Sum256([]byte(fmt.Sprintf("%q/%q/%q/%q/%q/%q/%q", parent, project, model, task, module, scope, account)))), nil
}

func (s *Service) budgetModel(ctx context.Context, model string, p *Ref) (string, bool, error) {
	host, ok := s.host().(BudgetHost)
	if !ok {
		return model, false, nil // older embedding/test hosts
	}
	if model == "" && p != nil && p.Kind == "alma" {
		if t := s.host().Thread(ctx, p.ThreadID); t != nil {
			model = t.Model
		}
	}
	if model == "" {
		return "", false, errf(400, "specify a provider-qualified --model; no stored model is available")
	}
	codex, err := host.LeadModelPool(ctx, model)
	return model, codex, err
}

func (s *Service) sendLeadAlma(ctx context.Context, id, text, from, model, effort string) (int, any) {
	if h, ok := s.host().(BudgetHost); ok {
		return h.SendLeadAlma(ctx, id, text, from, model, effort)
	}
	return s.host().SendAlma(ctx, id, text, from, model, effort)
}

func (s *Service) codexBusy(ctx context.Context, child leadBudgetChild) bool {
	p := ParseRef(child.ref)
	if p == nil {
		return false
	}
	if p.Kind == "alma" {
		t := s.host().Thread(ctx, p.ThreadID)
		if t == nil || t.Model == "" {
			return false
		}
		h, ok := s.host().(BudgetHost)
		if !ok {
			return false
		}
		codex, err := h.LeadModelPool(ctx, t.Model)
		if err != nil || !codex {
			return false
		}
		st := s.host().AlmaStatus(ctx, p.ThreadID)
		return t.Generating || st == nil || st.State == "working" || st.State == "running" || st.State == "starting"
	}
	if child.agent != "codex" || p.ComputerID != "" {
		return false
	}
	pane := s.snapPanes()[p.Pane]
	return child.fresh || pane != nil && (pane.AgentStatus == "working" || pane.AgentStatus == "starting")
}

type leadBudgetClaim struct {
	ref   string
	ready chan struct{}
}

func (c *leadBudgetClaim) noteRef() {
	if c.ready != nil {
		close(c.ready)
		c.ready = nil
	}
}

// Hold admission across acknowledgement. The next admission reads actual
// activity; no lock or cancellation is held for the lifetime of a turn.
func (s *Service) admitCodex(ctx context.Context, ref string, creating bool) (func(), error) {
	s.budgetMu.Lock()
	if claim := s.budgetClaim; claim != nil {
		held, ready := claim.ref, claim.ready
		s.budgetMu.Unlock()
		if ready != nil {
			// The first caller may be between admission and chat allocation.
			// Wait only for its reference, never for the turn or a model response.
			timer := time.NewTimer(250 * time.Millisecond)
			defer timer.Stop()
			select {
			case <-ready:
				s.budgetMu.Lock()
				held = claim.ref
				s.budgetMu.Unlock()
			case <-timer.C:
			case <-ctx.Done():
			}
		}
		return nil, errf(409, "Codex subscription is busy (%s); retain this request and retry after it is idle", held)
	}
	s.lock()
	var children []leadBudgetChild
	for _, l := range s.leads {
		for _, c := range l.Children {
			children = append(children, leadBudgetChild{c.Ref, c.Agent, s.freshAt[c.Ref] > 0 && s.now()-s.freshAt[c.Ref] < freshMs})
		}
	}
	s.mu.Unlock()
	for _, c := range children {
		if s.codexBusy(ctx, c) {
			s.budgetMu.Unlock()
			return nil, errf(409, "Codex subscription is busy (%s); retain this request and retry after it is idle", c.ref)
		}
	}
	claim := &leadBudgetClaim{ref: ref}
	if creating {
		claim.ready = make(chan struct{})
	}
	s.budgetClaim = claim
	s.budgetMu.Unlock()
	return func() {
		s.budgetMu.Lock()
		s.budgetClaim = nil
		claim.noteRef()
		s.budgetMu.Unlock()
	}, nil
}

func (s *Service) codexRef(ref string) {
	s.budgetMu.Lock()
	if c := s.budgetClaim; c != nil {
		c.ref = ref
		c.noteRef()
	}
	s.budgetMu.Unlock()
}

func leadBatchText(b *jsonx.Object) (string, error) {
	parts, ok := b.Val("changes").([]any)
	if !ok || len(parts) == 0 || len(parts) > 16 {
		return "", errf(400, "changes must contain 1 to 16 incremental messages")
	}
	var delta []string
	size := 0
	for _, part := range parts {
		x := trimmed(part)
		size += len(x)
		if x == "" || size > 16000 {
			return "", errf(400, "changes must be nonempty and at most 16000 bytes")
		}
		delta = append(delta, x)
	}
	return strings.Join(delta, "\n\n"), nil
}

func (s *Service) holdBatch(binding string) (func(), error) {
	s.budgetMu.Lock()
	defer s.budgetMu.Unlock()
	if s.budgetBatches == nil {
		s.budgetBatches = make(map[string]bool)
	}
	if s.budgetBatches[binding] {
		return nil, errf(409, "batch creation is in flight; retain the request and retry")
	}
	s.budgetBatches[binding] = true
	return func() { s.budgetMu.Lock(); delete(s.budgetBatches, binding); s.budgetMu.Unlock() }, nil
}
