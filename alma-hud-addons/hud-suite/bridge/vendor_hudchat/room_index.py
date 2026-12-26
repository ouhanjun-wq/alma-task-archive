def directory(tasks,rows):
    return {'tasks':list(tasks.groups(rows).values()),'appearances':{}}
